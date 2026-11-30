#
# Copyright (C) 2026 The LuCI Team <luci@lists.subsignal.org>
#
# This is free software, licensed under the Apache License, Version 2.0 .
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-theme-bbr
# luci.mk keys the Build/Prepare hook on LUCI_NAME, which otherwise defaults to the
# checkout's directory name; a renamed checkout would silently skip the hook below.
LUCI_NAME:=luci-theme-bbr

LUCI_TITLE:=BBR Theme
LUCI_DEPENDS:=+luci-base
LUCI_PKGARCH:=all

PKG_LICENSE:=Apache-2.0
PKG_LICENSE_FILES:=LICENSE

define Build/Prepare/luci-theme-bbr
	$(CP) $(CURDIR)/LICENSE $(PKG_BUILD_DIR)/
endef

define Package/luci-theme-bbr/postrm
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

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature
