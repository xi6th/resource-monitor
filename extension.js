import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Proc from './lib/proc.js';

const TRACK_W = 328;      // inner width of the menu (360px minus 2 x 16px padding)
const CORE_H = 26;        // height of a per-core bar
const MENU_TICK_SECS = 1; // refresh rate while the menu is open
const DISK_EVERY_TICKS = 10;

const decoder = new TextDecoder();

function readFile(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? decoder.decode(bytes) : null;
    } catch (_e) {
        return null;
    }
}

function readNumber(path) {
    const t = readFile(path);
    return t === null ? null : Number(t.trim());
}

const levelClass = f => (f >= 0.9 ? 'rm-bad' : (f >= 0.7 ? 'rm-warn' : 'rm-ok'));

/** Find the hwmon temperature inputs for the CPU and the primary drive. */
function discoverTemps() {
    const found = {cpu: null, drive: null};
    const cpuNames = ['coretemp', 'k10temp', 'zenpower', 'cpu_thermal'];
    let dir;
    try {
        dir = GLib.Dir.open('/sys/class/hwmon', 0);
    } catch (_e) {
        return found;
    }
    let entry;
    let acpi = null;
    while ((entry = dir.read_name()) !== null) {
        const base = `/sys/class/hwmon/${entry}`;
        const name = (readFile(`${base}/name`) ?? '').trim();
        if (cpuNames.includes(name) && !found.cpu) {
            let pick = `${base}/temp1_input`;
            for (let i = 1; i <= 16; i++) {
                const label = (readFile(`${base}/temp${i}_label`) ?? '').trim();
                if (/^(Package id 0|Tctl|Tdie)$/.test(label)) {
                    pick = `${base}/temp${i}_input`;
                    break;
                }
            }
            if (readNumber(pick) !== null)
                found.cpu = pick;
        } else if (name === 'acpitz' && readNumber(`${base}/temp1_input`) !== null) {
            acpi = `${base}/temp1_input`;
        } else if (name === 'nvme' && !found.drive && readNumber(`${base}/temp1_input`) !== null) {
            found.drive = `${base}/temp1_input`;
        }
    }
    dir.close();
    found.cpu ??= acpi;
    return found;
}

function makeBar() {
    const fill = new St.Widget({
        style_class: 'rm-fill rm-ok',
        x_expand: true,
        x_align: Clutter.ActorAlign.START,
        y_expand: true,
    });
    const track = new St.Bin({
        style_class: 'rm-track',
        child: fill,
    });
    track.set_width(TRACK_W);
    fill.set_width(0);
    return {track, fill};
}

function setBar(bar, frac) {
    const f = Math.min(1, Math.max(0, frac));
    bar.fill.set_width(Math.round(TRACK_W * f));
    bar.fill.style_class = `rm-fill ${levelClass(f)}`;
}

function makeCore() {
    const fill = new St.Widget({
        style_class: 'rm-core-fill rm-ok',
        x_expand: true,
        y_expand: true,
        y_align: Clutter.ActorAlign.END,
    });
    fill.set_height(0);
    const track = new St.Bin({style_class: 'rm-core', child: fill, x_expand: true});
    track.set_height(CORE_H);
    return {track, fill};
}

function setCore(core, frac) {
    const f = Math.min(1, Math.max(0, frac));
    core.fill.set_height(Math.max(f > 0 ? 2 : 0, Math.round(CORE_H * f)));
    core.fill.style_class = `rm-core-fill ${levelClass(f)}`;
}

function label(text, styleClass, extra = {}) {
    return new St.Label({text, style_class: styleClass, y_align: Clutter.ActorAlign.CENTER, ...extra});
}

function queryFilesystem(path, cancellable) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).query_filesystem_info_async(
            'filesystem::size,filesystem::free', GLib.PRIORITY_DEFAULT, cancellable,
            (file, res) => {
                try {
                    const info = file.query_filesystem_info_finish(res);
                    resolve({
                        size: info.get_attribute_uint64('filesystem::size'),
                        free: info.get_attribute_uint64('filesystem::free'),
                    });
                } catch (e) {
                    reject(e);
                }
            });
    });
}

const ResourceIndicator = GObject.registerClass(
class ResourceIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.5, 'Resource Monitor');
        this._settings = extension.getSettings();
        this._ext = extension;
        this._cancellable = new Gio.Cancellable();
        this._timeoutId = 0;
        this._ticks = 0;
        this._prev = null;     // previous cpu / net samples
        this._physical = new Map();
        this._temps = discoverTemps();
        this._diskSig = '';
        this._diskRows = new Map();
        this._diskBusy = false;
        this._last = {};

        this._buildPanel();
        this._buildMenu();

        this._menuId = this.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._ticks = 0;
                this._tick();
            }
            this._schedule();
        });
        this._settingsId = this._settings.connect('changed', () => {
            this._applySettings();
            this._schedule();
            this._tick();
        });

        this._applySettings();
        this._tick();
        this._schedule();
    }

    _buildPanel() {
        const box = new St.BoxLayout({style_class: 'panel-status-menu-box rm-panel'});
        box.add_child(new St.Icon({
            gicon: Gio.FileIcon.new(
                Gio.File.new_for_path(`${this._ext.path}/icons/resource-monitor-symbolic.svg`)),
            style_class: 'system-status-icon',
        }));
        this._panel = {};
        for (const [key, tag] of [['cpu', 'CPU'], ['memory', 'MEM'], ['network', 'NET'], ['temperature', 'TEMP']]) {
            const item = new St.BoxLayout({style_class: 'rm-panel-item'});
            const tagLabel = label(tag, 'rm-tag');
            tagLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            item.add_child(tagLabel);
            const value = label('–', `rm-value${key === 'network' ? ' rm-value-net' : ''}`);
            item.add_child(value);
            box.add_child(item);
            this._panel[key] = {item, value};
        }
        this.add_child(box);
    }

    _block(title) {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        item.add_style_class_name('rm-block');
        const col = new St.BoxLayout({vertical: true, x_expand: true});
        const head = new St.BoxLayout({x_expand: true});
        const heading = label(title.toUpperCase(), 'rm-header', {x_expand: true});
        const value = label('–', 'rm-big');
        head.add_child(heading);
        head.add_child(value);
        col.add_child(head);
        item.add_child(col);
        this.menu.addMenuItem(item);
        return {item, col, value, heading};
    }

    _line(parent, text = '') {
        const l = label(text, 'rm-sub');
        l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        parent.add_child(l);
        return l;
    }

    _buildMenu() {
        this.menu.box.add_style_class_name('rm-menu');

        // CPU
        this._cpu = this._block('CPU');
        this._cpuName = this._line(this._cpu.col, Proc.shortCpuName(readFile('/proc/cpuinfo') ?? ''));
        this._cpuBar = makeBar();
        this._cpu.col.add_child(this._cpuBar.track);
        this._coreBox = new St.BoxLayout({style_class: 'rm-cores', x_expand: true});
        this._cores = [];
        this._cpu.col.add_child(this._coreBox);
        this._cpuLoad = this._line(this._cpu.col);
        this._cpuTemp = this._line(this._cpu.col);
        this._cpuLoad.add_style_class_name('rm-tight');
        this._cpuTemp.add_style_class_name('rm-tight');

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Memory
        this._mem = this._block('Memory');
        this._memBar = makeBar();
        this._mem.col.add_child(this._memBar.track);
        this._memUsed = this._line(this._mem.col);
        this._memUsed.add_style_class_name('rm-tight');
        this._memLine = this._line(this._mem.col);
        this._swapHead = new St.BoxLayout({style_class: 'rm-subhead', x_expand: true});
        this._swapHead.add_child(label('SWAP', 'rm-header', {x_expand: true}));
        this._swapValue = label('', 'rm-sub');
        this._swapHead.add_child(this._swapValue);
        this._mem.col.add_child(this._swapHead);
        this._swapBar = makeBar();
        this._mem.col.add_child(this._swapBar.track);

        // Network
        this._netSep = new PopupMenu.PopupSeparatorMenuItem();
        this.menu.addMenuItem(this._netSep);
        this._net = this._block('Network');
        this._net.value.text = '';
        const rates = new St.BoxLayout({style_class: 'rm-rates', x_expand: true});
        this._down = label('↓ –', 'rm-rate', {x_expand: true});
        this._up = label('↑ –', 'rm-rate', {x_expand: true});
        rates.add_child(this._down);
        rates.add_child(this._up);
        this._net.col.add_child(rates);
        this._netIface = this._line(this._net.col);
        this._netIface.add_style_class_name('rm-tight');

        // Disks
        this._diskSep = new PopupMenu.PopupSeparatorMenuItem();
        this.menu.addMenuItem(this._diskSep);
        this._disks = this._block('Disks');
        this._disks.value.text = '';
        this._diskBox = new St.BoxLayout({vertical: true, x_expand: true});
        this._disks.col.add_child(this._diskBox);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const prefs = new PopupMenu.PopupImageMenuItem('Settings', 'preferences-system-symbolic');
        prefs.add_style_class_name('rm-footer');
        prefs.connect('activate', () => this._ext.openPreferences());
        this.menu.addMenuItem(prefs);
    }

    _applySettings() {
        const s = this._settings;
        for (const key of Object.keys(this._panel))
            this._panel[key].item.visible = s.get_boolean(`panel-${key}`);
        this._coreBox.visible = s.get_boolean('show-per-core');
        for (const w of [this._netSep, this._net.item])
            w.visible = s.get_boolean('show-network');
        for (const w of [this._diskSep, this._disks.item])
            w.visible = s.get_boolean('show-disks');
        this._diskSig = '';
    }

    _schedule() {
        if (this._timeoutId)
            GLib.Source.remove(this._timeoutId);
        const secs = this.menu.isOpen ? MENU_TICK_SECS : this._settings.get_uint('refresh-interval');
        this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, secs, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _isPhysical(name) {
        let v = this._physical.get(name);
        if (v === undefined) {
            v = GLib.file_test(`/sys/class/net/${name}/device`, GLib.FileTest.EXISTS);
            this._physical.set(name, v);
        }
        return v;
    }

    _tick() {
        const open = this.menu.isOpen;
        const s = this._settings;
        const now = GLib.get_monotonic_time() / 1e6;
        const prev = this._prev;
        const cur = {t: now};

        // CPU
        const stat = Proc.parseCpuStat(readFile('/proc/stat') ?? '');
        cur.cpu = stat;
        let cpu = 0;
        let perCore = [];
        if (prev?.cpu?.total && stat.total) {
            cpu = Proc.cpuUsage(prev.cpu.total, stat.total);
            perCore = stat.cores.map((c, i) => (prev.cpu.cores[i] ? Proc.cpuUsage(prev.cpu.cores[i], c) : 0));
        }

        // Memory
        const mem = Proc.parseMeminfo(readFile('/proc/meminfo') ?? '');
        const memFrac = mem.total ? mem.used / mem.total : 0;

        // Network
        const net = Proc.parseNetDev(readFile('/proc/net/dev') ?? '', n => this._isPhysical(n));
        cur.net = net;
        let down = 0;
        let up = 0;
        const dt = prev ? now - prev.t : 0;
        if (prev?.net && dt > 0) {
            down = Math.max(0, (net.rx - prev.net.rx) / dt);
            up = Math.max(0, (net.tx - prev.net.tx) / dt);
        }
        this._prev = cur;

        // Temperatures (only read when something shows them)
        let cpuTemp = null;
        let driveTemp = null;
        if (s.get_boolean('panel-temperature') || open) {
            const c = this._temps.cpu ? readNumber(this._temps.cpu) : null;
            const d = this._temps.drive ? readNumber(this._temps.drive) : null;
            cpuTemp = c === null ? null : c / 1000;
            driveTemp = d === null ? null : d / 1000;
        }

        this._updatePanel({cpu, memFrac, down, up, cpuTemp});
        if (open) {
            this._updateMenu({cpu, perCore, mem, memFrac, net, down, up, cpuTemp, driveTemp});
            if (s.get_boolean('show-disks') && this._ticks % DISK_EVERY_TICKS === 0)
                this._refreshDisks();
            this._ticks++;
        }
    }

    _updatePanel({cpu, memFrac, down, up, cpuTemp}) {
        const set = (key, text, frac = 0) => {
            const v = this._panel[key].value;
            v.text = text;
            v.style_class = `rm-value${key === 'network' ? ' rm-value-net' : ''}${frac >= 0.9 ? ' rm-bad' : ''}`;
        };
        set('cpu', Proc.percent(cpu), cpu);
        set('memory', Proc.percent(memFrac), memFrac);
        set('network', `↓${Proc.formatRate(down, true)} ↑${Proc.formatRate(up, true)}`);
        set('temperature', cpuTemp === null ? 'n/a' : `${Math.round(cpuTemp)}°`, (cpuTemp ?? 0) >= 90 ? 1 : 0);
    }

    _updateMenu({cpu, perCore, mem, memFrac, net, down, up, cpuTemp, driveTemp}) {
        const s = this._settings;

        this._cpu.value.text = Proc.percent(cpu);
        setBar(this._cpuBar, cpu);
        if (s.get_boolean('show-per-core')) {
            while (this._cores.length < perCore.length) {
                const core = makeCore();
                this._cores.push(core);
                this._coreBox.add_child(core.track);
            }
            perCore.forEach((f, i) => setCore(this._cores[i], f));
        }
        const load = Proc.parseLoadavg(readFile('/proc/loadavg') ?? '');
        const up_s = Proc.parseUptime(readFile('/proc/uptime') ?? '');
        this._cpuLoad.text = `Load ${load.map(n => n.toFixed(2)).join('  ')}  ·  Up ${Proc.formatDuration(up_s)}`;
        const temps = [];
        if (cpuTemp !== null)
            temps.push(`CPU ${Math.round(cpuTemp)} °C`);
        if (driveTemp !== null)
            temps.push(`Drive ${Math.round(driveTemp)} °C`);
        this._cpuTemp.text = temps.join('  ·  ');
        this._cpuTemp.visible = temps.length > 0;

        this._mem.value.text = Proc.percent(memFrac);
        this._memUsed.text = `${Proc.formatBytes(mem.used)} of ${Proc.formatBytes(mem.total)} used`;
        setBar(this._memBar, memFrac);
        this._memLine.text = `Available ${Proc.formatBytes(mem.available)}  ·  Cached ${Proc.formatBytes(mem.cached)}`;
        const hasSwap = mem.swapTotal > 0;
        this._swapHead.visible = hasSwap;
        this._swapBar.track.visible = hasSwap;
        if (hasSwap) {
            this._swapValue.text = `${Proc.formatBytes(mem.swapUsed)} / ${Proc.formatBytes(mem.swapTotal)}`;
            setBar(this._swapBar, mem.swapUsed / mem.swapTotal);
        }

        if (s.get_boolean('show-network')) {
            this._down.text = `↓ ${Proc.formatRate(down)}`;
            this._up.text = `↑ ${Proc.formatRate(up)}`;
            this._netIface.text = net.ifaces.length
                ? `${net.ifaces.join(', ')}  ·  ${Proc.formatBytes(net.rx)} in  ·  ${Proc.formatBytes(net.tx)} out since boot`
                : 'No physical network interface';
        }
    }

    async _refreshDisks() {
        if (this._diskBusy)
            return;
        this._diskBusy = true;
        try {
            const mounts = Proc.parseMounts(readFile('/proc/self/mounts') ?? '');
            const results = await Promise.all(mounts.map(m =>
                queryFilesystem(m, this._cancellable).catch(() => null)));
            const sig = mounts.join('\n');
            if (sig !== this._diskSig) {
                this._diskSig = sig;
                this._diskBox.destroy_all_children();
                this._diskRows.clear();
                mounts.forEach((m, i) => {
                    const head = new St.BoxLayout({style_class: i === 0 ? '' : 'rm-subhead', x_expand: true});
                    const name = label(m, 'rm-disk-name', {x_expand: true});
                    name.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
                    const value = label('', 'rm-sub');
                    head.add_child(name);
                    head.add_child(value);
                    const bar = makeBar();
                    this._diskBox.add_child(head);
                    this._diskBox.add_child(bar.track);
                    this._diskRows.set(m, {value, bar});
                });
            }
            mounts.forEach((m, i) => {
                const r = results[i];
                const row = this._diskRows.get(m);
                if (!r || !row || !r.size)
                    return;
                const used = r.size - r.free;
                row.value.text = `${Proc.formatBytes(used)} / ${Proc.formatBytes(r.size)}`;
                setBar(row.bar, used / r.size);
            });
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(`Resource Monitor: ${e}`);
        } finally {
            this._diskBusy = false;
        }
    }

    destroy() {
        this._cancellable.cancel();
        if (this._timeoutId) {
            GLib.Source.remove(this._timeoutId);
            this._timeoutId = 0;
        }
        this.menu.disconnect(this._menuId);
        this._settings.disconnect(this._settingsId);
        this._settings = null;
        super.destroy();
    }
});

export default class ResourceMonitorExtension extends Extension {
    enable() {
        this._indicator = new ResourceIndicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
