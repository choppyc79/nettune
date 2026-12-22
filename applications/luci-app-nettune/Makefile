include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for nettune
LUCI_DEPENDS:=+luci-base +nettune
LUCI_PKGARCH:=all

PKG_VERSION:=$(strip $(shell cat $(CURDIR)/../../net/nettune/files/version))
PKG_RELEASE:=2
PKG_PO_VERSION:=$(PKG_VERSION)-r$(PKG_RELEASE)
PKG_LICENSE:=GPL-2.0-only
# the same version and release as nettune, so upgrading either one upgrades both
# (recursive: VERSION is set by package.mk, included below)
LUCI_EXTRA_DEPENDS=nettune (=$(VERSION))

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
