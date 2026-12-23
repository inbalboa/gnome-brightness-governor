import Gio from 'gi://Gio';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const PowerManagerProxyInterface = `
<node>
  <interface name="org.freedesktop.UPower">
    <property name="OnBattery" type="b" access="read"/>
    <method name="EnumerateDevices">
      <returns type="ao"/>
    </method>
  </interface>
</node>`;
const PowerManagerProxy = Gio.DBusProxy.makeProxyWrapper(PowerManagerProxyInterface);

const DeviceProxyInterface = `
<node>
  <interface name="org.freedesktop.UPower.Device">
    <property name="Online" type="b" access="read"/>
  </interface>
</node>`;
const DeviceProxy = Gio.DBusProxy.makeProxyWrapper(DeviceProxyInterface);

export default class ScreenBrightnessGovernorExtension extends Extension {
    enable() {
        this._settings = null;
        this._brightnessAcId = null;
        this._brightnessBatteryId = null;
        this._brightnessManagerChangedId = null;
        this._powerManagerProxy = null;
        this._linePowerProxies = [];

        this._settings = this.getSettings();
        this._brightnessAcId = this._settings.connect('changed::brightness-ac', () => {
            if (this._isOnAC())
                this._updateScreenBrightness();
        });
        this._brightnessBatteryId = this._settings.connect('changed::brightness-battery', () => {
            if (!this._isOnAC())
                this._updateScreenBrightness();
        });

        if (Main.brightnessManager) {
            this._brightnessManagerChangedId = Main.brightnessManager.connect('changed', () => {
                if (Main.brightnessManager.globalScale && this._brightnessManagerChangedId) {
                    Main.brightnessManager.disconnect(this._brightnessManagerChangedId);
                    this._brightnessManagerChangedId = null;
                    this._updateScreenBrightness();
                }
            });
        }

        this._powerManagerProxy = new PowerManagerProxy(
            Gio.DBus.system,
            'org.freedesktop.UPower',
            '/org/freedesktop/UPower',
            (proxy, error) => {
                if (error) {
                    console.error('Failed to connect to the org.freedesktop.UPower D-Bus interface', error);
                    return;
                }
                if (proxy !== this._powerManagerProxy)
                    return;
                proxy.connectObject('g-properties-changed', (_proxy, properties) => {
                    if (properties.lookup_value('OnBattery', null) !== null)
                        this._updateScreenBrightness();
                }, this);
                this._setupLinePowerDevices();
                this._updateScreenBrightness();
            }
        );
    }

    disable() {
        // This extension uses the 'unlock-dialog' session mode to be able
        // to switch the screen brightness when the screen is locked.
        if (this._powerManagerProxy) {
            this._powerManagerProxy.disconnectObject(this);
            this._powerManagerProxy = null;
        }

        for (const proxy of this._linePowerProxies) {
            proxy.disconnectObject(this);
        }
        this._linePowerProxies = [];

        if (this._brightnessManagerChangedId && Main.brightnessManager) {
            Main.brightnessManager.disconnect(this._brightnessManagerChangedId);
            this._brightnessManagerChangedId = null;
        }

        if (this._brightnessBatteryId && this._settings) {
            this._settings.disconnect(this._brightnessBatteryId);
            this._brightnessBatteryId = null;
        }
        if (this._brightnessAcId && this._settings) {
            this._settings.disconnect(this._brightnessAcId);
            this._brightnessAcId = null;
        }
        this._settings = null;
    }

    _isOnAC() {
        const proxy = this._powerManagerProxy;
        if (proxy == null || proxy.OnBattery == null)
            return null;
        // The physical AC adapter sets OnBattery to false. A USB-C dock that
        // powers the device does not, so also treat any online line-power
        // device (AC adapter or USB-C port) as being on AC power.
        if (proxy.OnBattery === false)
            return true;
        for (const device of this._linePowerProxies) {
            if (device != null && device.Online === true)
                return true;
        }
        return false;
    }

    _setupLinePowerDevices() {
        if (!this._powerManagerProxy)
            return;
        this._powerManagerProxy.EnumerateDevices((devices, error) => {
            if (error || !this._powerManagerProxy)
                return;
            for (const path of devices) {
                if (path.includes('line_power'))
                    this._connectLinePowerDevice(path);
            }
        });
    }

    _connectLinePowerDevice(path) {
        const proxy = new DeviceProxy(
            Gio.DBus.system,
            'org.freedesktop.UPower',
            path,
            (proxy, error) => {
                if (error)
                    return;
                if (!this._linePowerProxies.includes(proxy))
                    return;
                proxy.connectObject('g-properties-changed', (_proxy, properties) => {
                    if (properties.lookup_value('Online', null) !== null)
                        this._updateScreenBrightness();
                }, this);
                this._updateScreenBrightness();
            }
        );
        this._linePowerProxies.push(proxy);
    }

    _updateScreenBrightness() {
        if (!Main.brightnessManager?.globalScale || this._powerManagerProxy?.OnBattery == null)
            return;

        const onAC = this._isOnAC();
        if (onAC === null)
            return;

        const key = onAC ? 'brightness-ac' : 'brightness-battery';
        Main.brightnessManager.globalScale.value = this._settings.get_int(key) / 100;
    }
}
