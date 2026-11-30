#!/bin/sh
#
# Static checks for the luci-theme-bbr package.
#
# Runs with POSIX sh + python3 only; this is not an OpenWrt build tree, so
# nothing here compiles or installs the package.
#
set -u

pkg_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
failures=0

pass() { printf 'ok   - %s\n' "$1"; }
fail() { printf 'FAIL - %s\n' "$1"; failures=$((failures + 1)); }

check() {
	# check <description> <file> <grep-pattern>
	if grep -q -- "$3" "$2" 2>/dev/null; then
		pass "$1"
	else
		fail "$1 (pattern not found: $3)"
	fi
}

check_not() {
	# check_not <description> <file> <grep-pattern>
	if grep -q -- "$3" "$2" 2>/dev/null; then
		fail "$1 (unexpected pattern found: $3)"
	else
		pass "$1"
	fi
}

mk="$pkg_dir/Makefile"
menu="$pkg_dir/root/usr/share/luci/menu.d/luci-theme-bbr.json"
acl="$pkg_dir/root/usr/share/rpcd/acl.d/luci-theme-bbr.json"
uci="$pkg_dir/root/etc/uci-defaults/30_luci-theme-bbr"

printf '== luci-theme-bbr package checks ==\n'

for f in "$mk" "$menu" "$acl" "$uci" \
	 "$pkg_dir/LICENSE" \
	 "$pkg_dir/ucode/template/themes/bbr/header.ut" \
	 "$pkg_dir/ucode/template/themes/bbr/footer.ut" \
	 "$pkg_dir/ucode/template/themes/bbr/sysauth.ut" \
	 "$pkg_dir/po/templates/bbr.pot" \
	 "$pkg_dir/po/zh_Hans/bbr.po" \
	 "$pkg_dir/root/usr/share/rpcd/ucode/luci.bbr" \
	 "$pkg_dir/root/usr/share/rpcd/ucode/luci_bbr_parse.uc" \
	 "$pkg_dir/htdocs/luci-static/resources/bbr-panels.js" \
	 "$pkg_dir/htdocs/luci-static/resources/bbr-ia.js" \
	 "$pkg_dir/htdocs/luci-static/resources/bbr-lifecycle.js" \
	 "$pkg_dir/htdocs/luci-static/resources/bbr-router.js" \
	 "$pkg_dir/htdocs/luci-static/resources/bbr-shell.js" \
	 "$pkg_dir/htdocs/luci-static/resources/bbr-theme.js" \
	 "$pkg_dir/htdocs/luci-static/resources/view/bbr/dashboard.js" \
	 "$pkg_dir/htdocs/luci-static/resources/view/bbr/clients.js" \
	 "$pkg_dir/htdocs/luci-static/bbr/base.css" \
	 "$pkg_dir/htdocs/luci-static/bbr/cascade.css" \
	 "$pkg_dir/htdocs/luci-static/bbr/dashboard.css" \
	 "$pkg_dir/htdocs/luci-static/bbr/logo.svg"; do
	if [ -f "$f" ]; then
		pass "exists: ${f#$pkg_dir/}"
	else
		fail "missing file: ${f#$pkg_dir/}"
	fi
done

printf '\n-- Makefile --\n'
check 'package name is pinned through LUCI_NAME' "$mk" '^LUCI_NAME:=luci-theme-bbr$'
check_not 'package name is not duplicated through PKG_NAME' "$mk" '^PKG_NAME:='
check 'depends only on luci-base' "$mk" '^LUCI_DEPENDS:=+luci-base$'
check_not 'architecture uses the luci.mk default' "$mk" '^LUCI_PKGARCH:=all$'
check 'license is Apache-2.0' "$mk" '^PKG_LICENSE:=Apache-2.0$'
check 'has a title' "$mk" '^LUCI_TITLE:=BBR Theme$'
check 'uses the upstream project URL' "$mk" '^LUCI_URL:=https://github\.com/ioldyao/luci-theme-bbr$'
check 'uses the upstream maintainer' "$mk" '^LUCI_MAINTAINER:=ioldyao$'
check 'includes luci.mk through TOPDIR' "$mk" '^include \$(TOPDIR)/feeds/luci/luci\.mk$'
check 'keeps the buildroot signature line' "$mk" '^# call BuildPackage - OpenWrt buildroot signature$'
check 'includes the OpenWrt rules.mk' "$mk" '^include \$(TOPDIR)/rules\.mk$'
check 'postinst uses LUCI_NAME in the package define' "$mk" '^define Package/\$(LUCI_NAME)/postinst$'
check 'postinst reloads rpcd' "$mk" '/etc/init\.d/rpcd reload'
check 'postinst verifies the luci.bbr ubus object' "$mk" '/bin/ubus list luci\.bbr'
check 'postinst restarts rpcd when verification fails' "$mk" '/etc/init\.d/rpcd restart'
check 'postrm uses LUCI_NAME in the package define' "$mk" '^define Package/\$(LUCI_NAME)/postrm$'
check 'postrm drops the bbr theme entry' "$mk" 'uci -q delete luci\.themes\.BBR'
check 'postrm resets a mediaurlbase that points at the theme' "$mk" 'uci -q set luci\.main\.mediaurlbase'
check 'postrm only resets a mediaurlbase that is ours' "$mk" 'uci -q get luci\.main\.mediaurlbase)" = "/luci-static/bbr"'
check 'postrm picks a theme directory that still exists' "$mk" '\[ -d "/www\$\$media" \]'
check 'postrm deletes the mediaurlbase when no theme is left' "$mk" 'uci -q delete luci\.main\.mediaurlbase'

printf '\n-- menu --\n'
python3 -I - "$menu" <<'PY'
import json, sys

path = sys.argv[1]
try:
    with open(path, encoding='utf-8') as fh:
        data = json.load(fh)
except Exception as exc:
    print('FAIL - menu json is not parsable: %s' % exc)
    sys.exit(1)

errors = []

if not isinstance(data, dict):
    errors.append('menu is not a json object')
    data = {}

if sorted(data.keys()) != ['admin/bbr', 'admin/bbr/clients', 'admin/bbr/dashboard']:
    errors.append('menu must register the bbr section with both pages, got: %s' % list(data.keys()))

entry = data.get('admin/bbr')
if not isinstance(entry, dict):
    errors.append('admin/bbr is not an object')
else:
    if entry.get('title') != 'BBR':
        errors.append('admin/bbr title is not "BBR"')
    action = entry.get('action')
    if not isinstance(action, dict) or action.get('type') != 'firstchild':
        errors.append('admin/bbr action is not firstchild')
    depends = entry.get('depends')
    if not isinstance(depends, dict) or depends.get('acl') != ['luci-theme-bbr']:
        errors.append('admin/bbr does not depend on the luci-theme-bbr acl group')
    if entry.get('order') != 0:
        errors.append('admin/bbr must use order 0 so it wins the server-side firstchild')

for route, path in (('admin/bbr/dashboard', 'bbr/dashboard'),
                     ('admin/bbr/clients', 'bbr/clients')):
    page = data.get(route)
    if not isinstance(page, dict):
        errors.append('%s is not an object' % route)
        continue
    action = page.get('action')
    if not isinstance(action, dict) or action.get('type') != 'view' or action.get('path') != path:
        errors.append('%s action is not view %s' % (route, path))
    depends = page.get('depends')
    if not isinstance(depends, dict) or depends.get('acl') != ['luci-theme-bbr']:
        errors.append('%s does not depend on the luci-theme-bbr acl group' % route)

for err in errors:
    print('FAIL - %s' % err)
if not errors:
    print('ok   - menu registers the bbr section with the expected shape')
sys.exit(1 if errors else 0)
PY
if [ $? -eq 0 ]; then
	pass 'menu json parses and matches the expected shape'
else
	fail 'menu json parsing/assertions'
fi

# The bbr is the intended server-side landing: its order must be lower
# than every other admin level menu entry in the tree, so the dispatcher's
# firstchild resolution picks the bbr and not a third party dashboard.
repo_root=$(CDPATH= cd -- "$pkg_dir/../.." && pwd)
python3 -I - "$repo_root" "$menu" <<'PY'
import json, os, sys

root = sys.argv[1]
theme_path = os.path.realpath(sys.argv[2])

errors = []

try:
    with open(theme_path, encoding='utf-8') as fh:
        theme = json.load(fh)
except Exception as exc:
    print('FAIL - theme menu json is not parsable: %s' % exc)
    sys.exit(1)

order = theme.get('admin/bbr', {}).get('order')

others = []
for base, dirs, files in os.walk(root):
    if 'usr/share/luci/menu.d' not in base.replace(os.sep, '/'):
        continue
    for name in files:
        if not name.endswith('.json'):
            continue
        path = os.path.realpath(os.path.join(base, name))
        if path == theme_path:
            continue
        try:
            with open(path, encoding='utf-8') as fh:
                data = json.load(fh)
        except Exception:
            continue
        if not isinstance(data, dict):
            continue
        for route, entry in data.items():
            if not route.startswith('admin/') or not isinstance(entry, dict):
                continue
            others.append((route, entry.get('order', 10000), path))

if not isinstance(order, int):
    errors.append('admin/bbr order is not an integer')
else:
    for route, other, path in others:
        if not isinstance(other, int):
            other = 10000
        if not order < other:
            errors.append('admin/bbr order %d is not lower than %s (order %s) in %s' %
                          (order, route, other, os.path.relpath(path, root)))

for err in errors:
    print('FAIL - %s' % err)
if not errors:
    print('ok   - admin/bbr has the lowest admin level order (%d entries checked)' % len(others))
sys.exit(1 if errors else 0)
PY
if [ $? -eq 0 ]; then
	pass 'admin/bbr wins the server-side firstchild'
else
	fail 'admin/bbr does not have the lowest admin level order'
fi

printf '\n-- acl --\n'
python3 -I - "$acl" <<'PY'
import json, sys

path = sys.argv[1]
try:
    with open(path, encoding='utf-8') as fh:
        data = json.load(fh)
except Exception as exc:
    print('FAIL - acl json is not parsable: %s' % exc)
    sys.exit(1)

errors = []

groups = data.get('luci-theme-bbr')
if not isinstance(groups, dict):
    errors.append('acl does not define the luci-theme-bbr group')
    groups = {}

if 'write' in groups:
    errors.append('acl group must not declare a write scope')
if 'file' in groups:
    errors.append('acl group must not declare file grants')

read = groups.get('read')
if not isinstance(read, dict):
    errors.append('acl group does not declare a read scope')
else:
    ubus = read.get('ubus')
    if not isinstance(ubus, dict):
        errors.append('acl read scope has no ubus grants')
    else:
        for obj, methods in ubus.items():
            if not isinstance(methods, list) or not methods:
                errors.append('ubus grant for %s is not a non-empty list' % obj)
            elif obj == 'uci' and 'changes' not in methods:
                errors.append('ubus uci grant does not include changes')

        expected = {
            'luci.bbr': ['stat'],
            'network.interface': ['dump'],
            'system': ['board', 'info'],
            'uci': ['changes']
        }
        normalized = {obj: sorted(methods) for obj, methods in ubus.items()}
        if normalized != expected:
            errors.append('acl ubus grants differ from the dashboard RPC inventory')

if list(data.keys()) != ['luci-theme-bbr']:
    errors.append('acl file must only define the luci-theme-bbr group')

for err in errors:
    print('FAIL - %s' % err)
if not errors:
    print('ok   - acl declares read-only ubus scopes only')
sys.exit(1 if errors else 0)
PY
if [ $? -eq 0 ]; then
	pass 'acl json parses and is read-only'
else
	fail 'acl json parsing/assertions'
fi

printf '\n-- translations --\n'
python3 -I - "$pkg_dir" <<'PY'
import json
import os
import re
import sys

root = sys.argv[1]

call_re = re.compile(r"(?:^|[^\w.$])(?:_|translate)\s*\(\s*([\"\x27])((?:\\.|(?!\1).)*?)\1", re.S)
placeholder_re = re.compile(r"%(?:\d+\$)?[sd]")

def decode_js_string(raw):
    out = []
    i = 0
    escapes = {
        "n": "\n",
        "r": "\r",
        "t": "\t",
        "\\": "\\",
        "\"": "\"",
        "\x27": "\x27",
    }

    while i < len(raw):
        if raw[i] != "\\" or i + 1 >= len(raw):
            out.append(raw[i])
            i += 1
            continue

        esc = raw[i + 1]
        if esc == "x" and i + 3 < len(raw):
            try:
                out.append(chr(int(raw[i + 2:i + 4], 16)))
                i += 4
                continue
            except ValueError:
                pass
        if esc == "u" and i + 5 < len(raw):
            try:
                out.append(chr(int(raw[i + 2:i + 6], 16)))
                i += 6
                continue
            except ValueError:
                pass

        out.append(escapes.get(esc, esc))
        i += 2

    return "".join(out)

def collapse(value):
    return re.sub(r"[ \t\n]+", " ", value).strip()

def json_strings(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if key in ("title", "description") and isinstance(item, str):
                yield item
            else:
                yield from json_strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from json_strings(item)

def source_strings(root):
    found = set()

    for base, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in {".git", "po"}]
        for name in files:
            path = os.path.join(base, name)
            rel = os.path.relpath(path, root).replace(os.sep, "/")

            if name.endswith((".js", ".ut", ".uc")):
                try:
                    text = open(path, encoding="utf-8").read()
                except UnicodeDecodeError:
                    continue
                for match in call_re.finditer(text):
                    value = collapse(decode_js_string(match.group(2)))
                    if value:
                        found.add(value)

            if name.endswith(".json") and ("/menu.d/" in "/" + rel or "/acl.d/" in "/" + rel):
                try:
                    data = json.load(open(path, encoding="utf-8"))
                except Exception:
                    continue
                for value in json_strings(data):
                    value = collapse(value)
                    if value:
                        found.add(value)

    return found

def parse_catalog(path):
    text = open(path, encoding="utf-8").read()
    entries = {}

    for block in re.split(r"\n\s*\n", text):
        lines = block.splitlines()
        if not lines or lines[0].startswith("#~"):
            continue

        msgid = None
        msgstr = ""
        field = None

        for line in lines:
            if line.startswith("msgid "):
                msgid = json.loads(line[6:].strip())
                field = "msgid"
            elif line.startswith("msgstr "):
                msgstr = json.loads(line[7:].strip())
                field = "msgstr"
            elif line.startswith("\"") and field == "msgid":
                msgid += json.loads(line.strip())
            elif line.startswith("\"") and field == "msgstr":
                msgstr += json.loads(line.strip())

        if msgid:
            entries[msgid] = msgstr

    return entries

pot = parse_catalog(os.path.join(root, "po/templates/bbr.pot"))
po = parse_catalog(os.path.join(root, "po/zh_Hans/bbr.po"))
source = source_strings(root)

errors = []

for label, values in (
    ("source strings missing from the template", sorted(source - set(pot))),
    ("template entries missing from the translation", sorted(set(pot) - set(po))),
    ("translation entries missing from the template", sorted(set(po) - set(pot))),
    ("template entries not present in the source scan", sorted(set(pot) - source)),
):
    if values:
        errors.append("%s: %s" % (label, ", ".join(repr(v) for v in values[:8])))

for msgid, msgstr in sorted(po.items()):
    if not msgstr:
        errors.append("empty zh_Hans translation for %r" % msgid)
    if re.search(r"^ | $| {2,}", msgid):
        errors.append("msgid has leading, trailing or repeated whitespace: %r" % msgid)
    if placeholder_re.findall(msgid) != placeholder_re.findall(msgstr):
        errors.append("placeholder mismatch for %r" % msgid)

for err in errors:
    print("FAIL - %s" % err)
if not errors:
    print("ok   - translation catalogs cover %d extracted strings" % len(source))
sys.exit(1 if errors else 0)
PY
if [ $? -eq 0 ]; then
	pass 'translation catalogs cover every extracted string'
else
	fail 'translation catalog coverage/assertions'
fi

printf '\n-- rpcd plugin --\n'
#
# rpcd publishes a ucode plugin under the name of the file it loads, so the
# file has to be called after the ubus object it returns. A "luci_bbr.uc"
# next to the parser stays a plain require() library and publishes nothing,
# which leaves the acl grant pointing at an object that does not exist.
#
if [ -f "$pkg_dir/root/usr/share/rpcd/ucode/luci.bbr" ]; then
	pass 'rpcd plugin is named after its ubus object'
else
	fail 'rpcd plugin must be root/usr/share/rpcd/ucode/luci.bbr'
fi

if [ -e "$pkg_dir/root/usr/share/rpcd/ucode/luci_bbr.uc" ]; then
	fail 'luci_bbr.uc is never loaded by rpcd; ship the plugin as luci.bbr'
else
	pass 'no .uc file pretends to be the rpcd plugin'
fi

if grep -q "'luci\.bbr':" "$pkg_dir/root/usr/share/rpcd/ucode/luci.bbr" 2>/dev/null; then
	pass 'plugin returns the luci.bbr object'
else
	fail 'plugin does not return the luci.bbr object'
fi

printf '\n-- templates --\n'
#
# Each .ut file is compiled on its own (luci.mk precompiles every *.ut), so
# every template must be a complete compilation unit. Set UCODEC to the host
# ucode binary to enforce this; without a compiler the check is skipped.
#
UCODEC=${UCODEC:-$(command -v ucode 2>/dev/null)}
if [ -n "$UCODEC" ]; then
	for t in header footer sysauth; do
		if "$UCODEC" -T -s -cno-interp,dynlink=luci.core,dynlink=digest,dynlink=log,dynlink=nl80211,dynlink=resolv,dynlink=rtnl,dynlink=ubus,dynlink=uci,dynlink=uloop \
			-o /dev/null "$pkg_dir/ucode/template/themes/bbr/$t.ut" >/dev/null 2>&1; then
			pass "$t.ut compiles with ucode"
		else
			fail "$t.ut does not compile with ucode"
		fi
	done
	for p in luci.bbr luci_bbr_parse.uc; do
		if "$UCODEC" -T -s -cno-interp,dynlink=fs \
			-o /dev/null "$pkg_dir/root/usr/share/rpcd/ucode/$p" >/dev/null 2>&1; then
			pass "$p compiles with ucode"
		else
			fail "$p does not compile with ucode"
		fi
	done
	if grep -q "REQUIRE_SEARCH_PATH.*rpcd/ucode" "$pkg_dir/root/usr/share/rpcd/ucode/luci.bbr"; then
		pass 'plugin makes its parser module available to rpcd'
	else
		fail 'plugin does not make its parser module available to rpcd'
	fi
else
	printf 'skip - no ucode compiler found (set UCODEC to enforce template syntax)\n'
fi

for t in header sysauth; do
	check_not "$t.ut must not boot the bbr shell" "$pkg_dir/ucode/template/themes/bbr/$t.ut" "require\(\s*['\"]bbr-shell['\"]"
done
check 'footer boots the lifecycle module' "$pkg_dir/ucode/template/themes/bbr/footer.ut" "bbrBootRequire('bbr-lifecycle')"
check 'footer boots the shell module' "$pkg_dir/ucode/template/themes/bbr/footer.ut" "bbrBootRequire('bbr-shell')"
check 'footer boots the router module' "$pkg_dir/ucode/template/themes/bbr/footer.ut" "bbrBootRequire('bbr-router')"
check_not 'footer never uses the bare L.require(bbr-shell) form' "$pkg_dir/ucode/template/themes/bbr/footer.ut" "L\.require('bbr-shell')"

# LuCI builds module URLs from the version of luci.js, which does not change
# when only this theme package is upgraded. The footer adds the theme version
# so a browser that cached a module under the old URL loads the new one.
check 'footer versions the theme modules with the package version' "$pkg_dir/ucode/template/themes/bbr/footer.ut" 'L\.env\.resource_version'
check 'footer takes the module version from the package' "$pkg_dir/ucode/template/themes/bbr/footer.ut" '{# PKG_VERSION #}'
check 'the theme menu registers the bbr section with both pages' "$menu" 'admin/bbr/clients'
check 'the theme menu registers the bbr dashboard page' "$menu" 'admin/bbr/dashboard'
check 'header opens the bbr shell' "$pkg_dir/ucode/template/themes/bbr/header.ut" 'id="bbr-shell"'
check 'header applies the stored colour scheme before the first paint' "$pkg_dir/ucode/template/themes/bbr/header.ut" 'data-darkmode'
check 'header opens the domain tab bar' "$pkg_dir/ucode/template/themes/bbr/header.ut" 'id="bbr-domains"'
check 'header opens the context sidebar' "$pkg_dir/ucode/template/themes/bbr/header.ut" 'id="bbr-context"'
check 'header opens the main content region' "$pkg_dir/ucode/template/themes/bbr/header.ut" 'id="maincontent"'
check 'sysauth provides the view container' "$pkg_dir/ucode/template/themes/bbr/sysauth.ut" 'id="view"'
check 'sysauth keeps the username field' "$pkg_dir/ucode/template/themes/bbr/sysauth.ut" 'name="luci_username"'
check 'sysauth keeps the password field' "$pkg_dir/ucode/template/themes/bbr/sysauth.ut" 'name="luci_password"'
check 'sysauth keeps the dynamic auth fields' "$pkg_dir/ucode/template/themes/bbr/sysauth.ut" 'auth_fields'
check 'sysauth keeps the dynamic auth html' "$pkg_dir/ucode/template/themes/bbr/sysauth.ut" 'auth_html'
check 'sysauth keeps the dynamic auth assets' "$pkg_dir/ucode/template/themes/bbr/sysauth.ut" 'auth_assets'

printf '\n-- stylesheets --\n'
header="$pkg_dir/ucode/template/themes/bbr/header.ut"
base="$pkg_dir/htdocs/luci-static/bbr/base.css"
css="$pkg_dir/htdocs/luci-static/bbr/cascade.css"

# The theme must style every existing LuCI widget itself: LuCI ships no shared
# base stylesheet, so the vendored base.css is the only widget styling.
check 'base.css keeps the LuCI section widget styles' "$base" '\.cbi-section'
check 'base.css keeps the LuCI value widget styles' "$base" '\.cbi-value'
check 'base.css keeps the LuCI button styles' "$base" '\.cbi-button\|\.btn'
check 'base.css keeps the LuCI table styles' "$base" '\.table'
check 'base.css keeps the LuCI alert styles' "$base" '\.alert-message'
check 'base.css keeps the loading spinner styles' "$base" '\.spinning'
check 'base.css keeps the login input styles' "$base" '\.cbi-input-text'

# No remote assets in either stylesheet: the theme must work offline.
check_not 'base.css does not fetch remote assets' "$base" 'url(http'
check_not 'cascade.css does not fetch remote assets' "$css" 'url(http'
check_not 'dashboard.css does not fetch remote assets' "$pkg_dir/htdocs/luci-static/bbr/dashboard.css" 'url(http'

# The stylesheet links carry a cache-busting ?v= query, which is part of the
# contract: without it a browser can keep serving the previous theme after an
# upgrade. Match the href with or without the query.
base_line=$(grep -n 'href="{{ media }}/base\.css' "$header" | head -n 1 | cut -d: -f1)
cascade_line=$(grep -n 'href="{{ media }}/cascade\.css' "$header" | head -n 1 | cut -d: -f1)
dashboard_line=$(grep -n 'href="{{ media }}/dashboard\.css' "$header" | head -n 1 | cut -d: -f1)
check 'stylesheet links carry a version query' "$header" 'cascade\.css?v='
if [ -n "$base_line" ] && [ -n "$cascade_line" ] && [ "$base_line" -lt "$cascade_line" ]; then
	pass 'header links base.css before cascade.css'
else
	fail "header must link base.css before cascade.css (base=${base_line:-missing}, cascade=${cascade_line:-missing})"
fi
if [ -n "$dashboard_line" ] && [ -n "$cascade_line" ] && [ "$cascade_line" -lt "$dashboard_line" ]; then
	pass 'header links dashboard.css after cascade.css'
else
	fail "header must link dashboard.css after cascade.css (cascade=${cascade_line:-missing}, dashboard=${dashboard_line:-missing})"
fi

printf '\n-- shell --\n'
shell="$pkg_dir/htdocs/luci-static/resources/bbr-shell.js"
css="$pkg_dir/htdocs/luci-static/bbr/cascade.css"
check 'the shell probes the server menu tree for the bbr action' "$shell" 'bbrActionAvailable'
check_not 'the shell does not use the router resolution as availability probe' "$shell" 'routerInstance\.resolve'
check 'the shell offers an overflow menu for the domain tabs' "$shell" 'bbr-domains-overflow'
check 'the shell marks the overflow menu as a popup' "$shell" "aria-haspopup"
check 'the shell keeps the domain tabs in a model list' "$shell" 'domainTabLinks'
check_not 'the domain tabs are not anchors with an href' "$shell" "'a', { href:.*data-bbr-domain"

# The domain tabs switch the context list; they must not navigate. They are
# therefore buttons without an href.
python3 -I - "$shell" <<'PY'
import sys

src = open(sys.argv[1], encoding='utf-8').read()
start = src.find('function renderDomains()')
end = src.find('function renderContext()', start)
body = src[start:end] if start != -1 else ''

errors = []

if "el('button'" not in body:
    errors.append('the domain tabs are not rendered as buttons')
if "type: 'button'" not in body:
    errors.append('the domain tabs do not declare type="button"')
if "'data-bbr-domain'" not in body:
    errors.append('the domain tabs do not carry data-bbr-domain')
if 'href' in body:
    errors.append('the domain tabs still carry an href')

for err in errors:
    print('FAIL - %s' % err)
if not errors:
    print('ok   - the domain tabs are buttons without an href')
sys.exit(1 if errors else 0)
PY
if [ $? -eq 0 ]; then
	pass 'the domain tabs are buttons that switch the context list'
else
	fail 'the domain tabs are not non-navigating buttons'
fi
check 'the layout pass only moves tabs that left the strip' "$shell" 'parentElement !== domainsNav'
check 'the shell offers a manual colour scheme switch' "$shell" 'bbr-darkmode'
check 'the shell remembers the colour scheme' "$shell" 'localStorage'
check_not 'the shell never uses an inline event handler' "$shell" 'onclick='
check 'the overflow button is hidden while it is not needed' "$css" 'bbr-domains-more\[hidden\]'
check 'the overflow popup is hidden while it is closed' "$css" 'bbr-domains-overflow\[hidden\]'
check 'the search result list is hidden while it is empty' "$css" 'bbr-search-results\[hidden\]'
check 'the footer catches a failing landing redirect' "$pkg_dir/ucode/template/themes/bbr/footer.ut" 'landing redirect failed'

printf '\n-- aborted requests --\n'
router="$pkg_dir/htdocs/luci-static/resources/bbr-router.js"
check 'the shell exports the aborted request helper' "$shell" 'isAbortedRequestError'
check 'the shell ignores an aborted bbr-ia load' "$shell" 'if (isAbortedRequestError(err))'
check 'the footer ignores an aborted module load' "$pkg_dir/ucode/template/themes/bbr/footer.ut" 'aborted by browser'
check 'the router does not fall back on an aborted mount' "$router" 'isAbortedError(ctx, error)'

printf '\n-- uci-defaults --\n'
check 'registers the bbr theme entry' "$uci" 'set_opt themes\.BBR /luci-static/bbr'
check 'guards writes behind an existing-value check' "$uci" 'uci -q get'
check_not 'does not set luci.main.mediaurlbase directly' "$uci" 'uci set .*main\.mediaurlbase'
check 'guards the theme choice on a fresh install' "$uci" 'PKG_UPGRADE'

# The mediaurlbase assignment must live inside the PKG_UPGRADE guard. Track
# the guard with a depth counter so a nested `if` cannot end the guard early,
# and reject any assignment that appears outside of it.
if awk '
	BEGIN { guarded = 0; depth = 0; assigned = 0; outside = 0 }
	{
		if (guarded) {
			if ($0 ~ /^[[:space:]]*if([[:space:]]|$)/)
				depth++
			if ($0 ~ /^[[:space:]]*fi([[:space:]]|$)/) {
				depth--
				if (depth == 0)
					guarded = 0
			}
		}
		if (!guarded && $0 !~ /^[[:space:]]*#/ &&
			$0 ~ /^[[:space:]]*if([[:space:]]|$)/ && $0 ~ /PKG_UPGRADE/) {
			guarded = 1
			depth = 1
		}
		if ($0 !~ /^[[:space:]]*#/ && $0 ~ /main\.mediaurlbase/) {
			assigned++
			if (!guarded)
				outside = 1
		}
	}
	END { exit((assigned > 0 && !outside) ? 0 : 1) }
' "$uci"; then
	pass 'mediaurlbase is only assigned inside the PKG_UPGRADE guard'
else
	fail 'mediaurlbase is assigned outside of the PKG_UPGRADE guard (or never assigned)'
fi

printf '\n-- theme guard --\n'
guard="$pkg_dir/htdocs/luci-static/resources/bbr-theme.js"
dashboard="$pkg_dir/htdocs/luci-static/resources/view/bbr/dashboard.js"
clients="$pkg_dir/htdocs/luci-static/resources/view/bbr/clients.js"
check 'the guard reads the active media directory' "$guard" 'env\.media'
check 'the guard owns the bbr media directory' "$guard" 'theme === THEME'
check 'the guard lands on an admin level view' "$guard" "'admin', 'status', 'overview'"
check 'the guard replaces the location instead of rendering' "$guard" 'ctx\.replace'
check 'a hand-off never settles, so the dispatcher renders once' "$guard" 'new Promise(() =>'
check 'the dashboard defers to the theme guard' "$dashboard" 'theme\.stepAsideFrom'
check 'the clients page defers to the theme guard' "$clients" 'theme\.stepAsideFrom'

printf '\n== %s ==\n' "$([ "$failures" -eq 0 ] && echo 'PASS' || echo 'FAIL')"
exit "$failures"
