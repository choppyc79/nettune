include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for nettune
LUCI_DEPENDS:=+luci-base +nettune
LUCI_PKGARCH:=all

PKG_VERSION:=$(strip $(shell cat $(CURDIR)/../../net/nettune/files/version))
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
