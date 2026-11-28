import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class ResourceMonitorPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({
            title: 'Resource Monitor',
            icon_name: 'computer-symbolic',
        });

        const switchRow = (title, subtitle, key, group) => {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
        };

        const panel = new Adw.PreferencesGroup({
            title: 'Top bar',
            description: 'Choose which readings appear next to the icon.',
        });
        switchRow('CPU usage', 'Total load across all cores', 'panel-cpu', panel);
        switchRow('Memory', 'Used memory as a share of the total', 'panel-memory', panel);
        switchRow('Network', 'Download and upload throughput', 'panel-network', panel);
        switchRow('Temperature', 'CPU package temperature, when a sensor is available', 'panel-temperature', panel);
        const interval = new Adw.SpinRow({
            title: 'Refresh interval',
            subtitle: 'Seconds between updates. The menu refreshes every second while open.',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 10, step_increment: 1, page_increment: 2}),
        });
        settings.bind('refresh-interval', interval, 'value', Gio.SettingsBindFlags.DEFAULT);
        panel.add(interval);
        page.add(panel);

        const menu = new Adw.PreferencesGroup({title: 'Menu'});
        switchRow('Per-core CPU bars', 'One bar for each logical processor', 'show-per-core', menu);
        switchRow('Network section', 'Throughput and totals for physical interfaces', 'show-network', menu);
        switchRow('Disks section', 'Usage of mounted local filesystems', 'show-disks', menu);
        page.add(menu);

        window.add(page);
    }
}
