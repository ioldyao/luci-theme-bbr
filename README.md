# luci-theme-bbr

A console-style theme for OpenWrt LuCI, built around the BBR router dashboard:
a status strip, a WAN throughput chart, a port front panel, client and flow
offload overview, and system health.

## Features

- **WAN throughput** over the last five minutes, with a printed scale
- **Port front panel**: one cell per physical port with link speed and both
  traffic directions
- **Flow offload**: hardware, software and not-offloaded connections, taken
  from the kernel conntrack markers (`HW_OFFLOAD` / `OFFLOAD`)
- **System health**: CPU, memory, temperature and storage
- **Network path** and the online client count
- Light and dark colour schemes, no external assets, works offline
- Responsive down to phone widths

## Install

Build it inside an OpenWrt buildroot as a package:

```sh
make package/luci-theme-bbr/compile
```

Then install the resulting theme and translation packages on the router:

```sh
apk add --allow-untrusted /tmp/luci-theme-bbr-*.apk /tmp/luci-i18n-bbr-zh-cn-*.apk
```

When reinstalling a development build whose git revision has not changed, apk
can treat the package as already installed and skip both the files and the
post-install script. Use `--force-reinstall` for those test iterations:

```sh
apk add --force-reinstall --allow-untrusted /tmp/luci-theme-bbr-*.apk /tmp/luci-i18n-bbr-zh-cn-*.apk
```

The theme registers itself as `luci.themes.BBR` and becomes the active theme
on a fresh install.

## Layout

```
htdocs/luci-static/bbr/          stylesheets and logo (dashboard.css: the dashboard)
htdocs/luci-static/resources/    the shell, router and dashboard modules
root/                            menu, ACL, rpcd plugin and uci defaults
ucode/template/themes/bbr/       header, footer and login templates
po/                              translation catalogs
tests/                           node test suite and package checks
tools/preview.mjs                offline dashboard render (node, no router needed)
```

## Preview

`node tools/preview.mjs out.html` renders the dashboard with sample counters
and inlines the stylesheets, so the page can be opened in a browser without a
router.

## Tests

```sh
node --test tests/*.test.mjs
sh tests/check-package.sh
```

## License

Apache-2.0. See [LICENSE](LICENSE).
