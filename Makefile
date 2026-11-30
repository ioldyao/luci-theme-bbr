#
# Copyright (C) 2026 The LuCI Team <luci@lists.subsignal.org>
#
# This is free software, licensed under the Apache License, Version 2.0 .
#

include $(TOPDIR)/rules.mk

# Pin the canonical LuCI package name; luci.mk otherwise derives it from the
# checkout's directory name.
LUCI_NAME:=luci-theme-bbr

LUCI_TITLE:=BBR Theme
LUCI_DEPENDS:=+luci-base
LUCI_URL:=https://github.com/ioldyao/luci-theme-bbr
LUCI_MAINTAINER:=ioldyao

PKG_LICENSE:=Apache-2.0
PKG_LICENSE_FILES:=LICENSE

define Package/$(LUCI_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	rm -f /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache/

	wait_for_bbr() {
		i=0
		while [ $$i -lt 5 ]; do
			/bin/ubus list luci.bbr >/dev/null 2>&1 && return 0
			sleep 1
			i=$$((i + 1))
		done
		return 1
	}

	/etc/init.d/rpcd reload 2>/dev/null

	if ! wait_for_bbr; then
		/etc/init.d/rpcd restart 2>/dev/null
		wait_for_bbr
	fi

	exit 0
}
endef

define Package/$(LUCI_NAME)/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	uci -q delete luci.themes.BBR

	# luci.main.mediaurlbase is a global LuCI setting, not part of this theme:
	# leaving it on /luci-static/bbr after the removal makes every LuCI page
	# load a stylesheet that no longer exists. Only undo our own value - a
	# theme the user picked afterwards belongs to the user.
	if [ "$$(uci -q get luci.main.mediaurlbase)" = "/luci-static/bbr" ]; then
		for media in $$(uci -q show luci.themes | cut -d= -f2 | tr -d "'"); do
			if [ "$$media" != "/luci-static/bbr" ] && [ -d "/www$$media" ]; then
				uci -q set luci.main.mediaurlbase="$$media"
				break
			fi
		done

		# Nothing usable is left: fall back to LuCI's own default rather than
		# pointing at a directory this package no longer provides.
		if [ "$$(uci -q get luci.main.mediaurlbase)" = "/luci-static/bbr" ]; then
			uci -q delete luci.main.mediaurlbase
		fi
	fi

	uci commit luci
}
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
