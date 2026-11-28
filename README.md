# Resource Monitor

A GNOME Shell extension that keeps CPU, memory, network, disk and temperature readings in the top bar, with a live breakdown in the menu.

![Resource Monitor menu](docs/menu.png)

## Features

- **Top bar:** choose any of CPU, memory, network throughput and CPU temperature. Values turn red above 90%.
- **CPU:** total usage, per-core bars, CPU model, load average and uptime.
- **Memory:** used, available and cached, plus swap when present.
- **Network:** live download and upload for physical interfaces (bridges, veth and VPN tunnels are excluded so traffic is not double counted), plus totals since boot.
- **Disks:** usage for mounted local filesystems.
- **Temperatures:** CPU package and NVMe drive, when the kernel exposes them through hwmon.
- No subprocesses and no dependencies: everything is read from `/proc` and `/sys`, and heavier work only happens while the menu is open.

Supports GNOME Shell 48.

## Install

```sh
git clone https://github.com/xi6th/resource-monitor.git
cd resource-monitor
gnome-extensions pack --force --extra-source=icons --extra-source=lib --extra-source=LICENSE .
gnome-extensions install --force resource-monitor@xi6th.shell-extension.zip
```

Log out and back in (Wayland) or press `Alt+F2`, `r` (X11), then:

```sh
gnome-extensions enable resource-monitor@xi6th
```

## Settings

Open the menu and choose **Settings**, or run `gnome-extensions prefs resource-monitor@xi6th`.

## Development

The parsing code in `lib/proc.js` does not depend on GNOME Shell and has tests:

```sh
gjs -m tests/proc.test.js
```

## License

GPL-2.0-or-later. See [LICENSE](LICENSE).
