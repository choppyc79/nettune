include $(TOPDIR)/rules.mk

PKG_NAME:=nettune
PKG_VERSION:=$(strip $(shell cat $(CURDIR)/files/version))
PKG_RELEASE:=1

PKG_LICENSE:=GPL-2.0-only

include $(INCLUDE_DIR)/package.mk

define Package/nettune
  SECTION:=net
  CATEGORY:=Network
  TITLE:=CPU governor, RPS/XPS/RFS, NIC interrupts and port features
  URL:=https://github.com/choppyc79/nettune
  PKGARCH:=all
endef

define Package/nettune/description
  Network tuning for OpenWrt routers: CPU governor, receive and transmit
  packet steering (RPS/XPS/RFS), NIC interrupt CPUs, port features and
  kernel network limits, from /etc/config/nettune. Stop puts back the
  settings in place before the first start.
  Optional: irqbalance for interrupt balancing, ethtool for EEE, flow
  control, GRO and link speed.
endef

define Package/nettune/conffiles
/etc/config/nettune
endef

define Build/Compile
endef

define Package/nettune/install
	$(INSTALL_DIR) $(1)/etc/config $(1)/etc/init.d $(1)/etc/hotplug.d/net $(1)/etc/hotplug.d/iface \
		$(1)/usr/sbin $(1)/usr/share/nettune $(1)/lib/upgrade/keep.d
	$(INSTALL_CONF) ./files/nettune.config $(1)/etc/config/nettune
	$(INSTALL_BIN) ./files/nettune.init $(1)/etc/init.d/nettune
	$(INSTALL_DATA) ./files/nettune.hotplug-net $(1)/etc/hotplug.d/net/99-nettune
	$(INSTALL_DATA) ./files/nettune.hotplug-iface $(1)/etc/hotplug.d/iface/10-nettune
	$(INSTALL_BIN) ./files/nettune-status $(1)/usr/sbin/nettune-status
	$(INSTALL_DATA) ./files/lib.sh $(1)/usr/share/nettune/lib.sh
	$(INSTALL_DATA) ./files/version $(1)/usr/share/nettune/version
	$(INSTALL_DATA) ./files/nettune.keep $(1)/lib/upgrade/keep.d/nettune
endef

$(eval $(call BuildPackage,nettune))
