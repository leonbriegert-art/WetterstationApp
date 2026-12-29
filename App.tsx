
import React, { useEffect, useRef, useState } from "react";

import {
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
  Pressable,
  Alert,
  ActivityIndicator,
} from "react-native";

import {
  BleManager,
  State,
  type Device,
  type Subscription,
} from "react-native-ble-plx";

// ============================================================
// 1. BLUETOOTH EINSTELLUNGEN
// ============================================================

const SERVICE_UUID =
  "12345678-1234-1234-1234-123456789001";

const CHARACTERISTIC_UUID =
  "12345678-1234-1234-1234-123456789002";

const DEVICE_NAME = "ESP32 Wetterstation";

// ============================================================
// 2. WETTERDATEN
// ============================================================

type WeatherData = {
  location: string;
  condition: string;
  temperature?: number;
  feelsLike?: number;
  humidity?: number;
  windSpeed?: number;
  precipitation?: number;
  updatedAt?: Date;
};

const initialWeather: WeatherData = {
  location: "Alt Madlitz",
  condition: "Warte auf Wetterdaten",
};

// ============================================================
// 3. BLUETOOTH-DATEN DEKODIEREN
// ============================================================

function decodeBase64(input: string): string {

  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

  let buffer = 0;
  let bits = 0;
  let output = "";

  for (const char of input.replace(/=+$/, "")) {

    const value = alphabet.indexOf(char);

    if (value < 0) continue;

    buffer = (buffer << 6) | value;
    bits += 6;

    if (bits >= 8) {

      bits -= 8;

      output += String.fromCharCode(
        (buffer >> bits) & 255
      );
    }
  }

  return output;
}

// ============================================================
// 4. BLUETOOTH-WETTERDATEN AUSLESEN
// ============================================================

function parseWeatherData(text: string): Partial<WeatherData> {

  const result: Partial<WeatherData> = {};

  const getNumber = (value: string): number | undefined => {

    const match = value.match(/-?\d+(?:[.,]\d+)?/);

    if (!match) return undefined;

    const number = Number(
      match[0].replace(",", ".")
    );

    return Number.isFinite(number) ? number : undefined;
  };

  const lines = text.split(/\r?\n/);

  for (const line of lines) {

    const separator = line.indexOf(":");

    if (separator < 0) continue;

    const key = line
      .substring(0, separator)
      .trim()
      .toLowerCase();

    const value = line
      .substring(separator + 1)
      .trim();

    switch (key) {

      case "ort":
        result.location = value;
        break;

      case "wetter":
        result.condition = value;
        break;

      case "temperatur":
        result.temperature = getNumber(value);
        break;

      case "gefuehlt":
      case "gefühlt":
        result.feelsLike = getNumber(value);
        break;

      case "luftfeuchtigkeit":
        result.humidity = getNumber(value);
        break;

      case "wind":
        result.windSpeed = getNumber(value);
        break;

      case "niederschlag":
        result.precipitation = getNumber(value);
        break;
    }
  }

  return result;
}

// ============================================================
// 5. WETTERSYMBOL AUSWÄHLEN
// ============================================================

function getWeatherIcon(condition: string): string {

  const weather = condition.toLowerCase();

  if (weather.includes("gewitter")) return "⛈️";

  if (weather.includes("schnee")) return "❄️";

  if (
    weather.includes("regen") ||
    weather.includes("niesel")
  ) return "🌧️";

  if (weather.includes("nebel")) return "🌫️";

  if (
    weather.includes("wolke") ||
    weather.includes("bewoelkt") ||
    weather.includes("bewölkt")
  ) return "☁️";

  if (weather.includes("heiter")) return "🌤️";

  if (weather.includes("sonnig")) return "☀️";

  return "🌤️";
}

// ============================================================
// 6. ZAHLEN FORMATIEREN
// ============================================================

function formatNumber(
  value: number | undefined,
  decimals = 1
): string {

  if (value === undefined) return "–";

  return value
    .toFixed(decimals)
    .replace(".", ",");
}

// ============================================================
// 7. HAUPT-APP
// ============================================================

export default function App() {

  // ----------------------------------------------------------
  // BLUETOOTH MANAGER
  // ----------------------------------------------------------

  const managerRef = useRef<BleManager | null>(null);

  const deviceRef = useRef<Device | null>(null);

  const notificationRef =
    useRef<Subscription | null>(null);

  const disconnectRef =
    useRef<Subscription | null>(null);

  const stateSubscriptionRef =
    useRef<Subscription | null>(null);

  const scanTimerRef =
    useRef<ReturnType<typeof setTimeout> | null>(null);

  const foundDeviceRef = useRef(false);

  const mountedRef = useRef(true);

  // ----------------------------------------------------------
  // APP STATUS
  // ----------------------------------------------------------

  const [bluetoothState, setBluetoothState] =
    useState<State>(State.Unknown);

  const [connected, setConnected] =
    useState(false);

  const [busy, setBusy] =
    useState(false);

  const [status, setStatus] =
    useState("Bereit zur Verbindung");

  const [weather, setWeather] =
    useState<WeatherData>(initialWeather);

  // ==========================================================
  // 8. WETTERDATEN ÜBERNEHMEN
  // ==========================================================

  function receiveWeather(base64: string) {

    const decoded = decodeBase64(base64);

    console.log("Bluetooth Wetterdaten:", decoded);

    const data = parseWeatherData(decoded);

    if (Object.keys(data).length === 0) return;

    setWeather(previous => ({
      ...previous,
      ...data,
      updatedAt: new Date(),
    }));
  }

  // ==========================================================
  // 9. BLUETOOTH INITIALISIEREN
  // ==========================================================

  useEffect(() => {

    mountedRef.current = true;

    const manager = new BleManager();

    managerRef.current = manager;

    const subscription = manager.onStateChange(
      state => {

        if (!mountedRef.current) return;

        setBluetoothState(state);

        if (state !== State.PoweredOn) {

          setStatus("Bluetooth nicht verfügbar");
        }
      },
      true
    );

    stateSubscriptionRef.current = subscription;

    return () => {

      mountedRef.current = false;

      if (scanTimerRef.current) {
        clearTimeout(scanTimerRef.current);
      }

      subscription.remove();

      notificationRef.current?.remove();

      disconnectRef.current?.remove();

      void manager.stopDeviceScan();

      void manager.destroy();

      managerRef.current = null;
    };

  }, []);

  // ==========================================================
  // 10. MIT ESP32 VERBINDEN
  // ==========================================================

  async function connectToDevice(deviceId: string) {

    const manager = managerRef.current;

    if (!manager) return;

    setBusy(true);

    setStatus("Verbinde mit Wetterstation...");

    try {

      const device = await manager.connectToDevice(
        deviceId,
        { timeout: 15000 }
      );

      const readyDevice =
        await device.discoverAllServicesAndCharacteristics();

      deviceRef.current = readyDevice;

      console.log("ESP32 verbunden:", readyDevice.name);

      // ------------------------------------------------------
      // VERBINDUNGSABBRUCH ÜBERWACHEN
      // ------------------------------------------------------

      disconnectRef.current?.remove();

      disconnectRef.current =
        manager.onDeviceDisconnected(
          readyDevice.id,
          () => {

            if (!mountedRef.current) return;

            notificationRef.current?.remove();

            notificationRef.current = null;

            deviceRef.current = null;

            setConnected(false);

            setBusy(false);

            setStatus("Verbindung verloren");
          }
        );

      // ------------------------------------------------------
      // BLUETOOTH NOTIFICATIONS AKTIVIEREN
      // ------------------------------------------------------

      notificationRef.current?.remove();

      notificationRef.current =
        readyDevice.monitorCharacteristicForService(
          SERVICE_UUID,
          CHARACTERISTIC_UUID,
          (error, characteristic) => {

            if (!mountedRef.current) return;

            if (error) {

              console.log("Notification Fehler:", error.message);

              setStatus("Fehler beim Datenempfang");

              return;
            }

            if (characteristic?.value) {

              receiveWeather(characteristic.value);

              setStatus("Wetterdaten werden empfangen");
            }
          }
        );

      // ------------------------------------------------------
      // AKTUELLE WETTERDATEN SOFORT AUSLESEN
      // ------------------------------------------------------

      const characteristic =
        await readyDevice.readCharacteristicForService(
          SERVICE_UUID,
          CHARACTERISTIC_UUID
        );

      if (characteristic.value) {

        receiveWeather(characteristic.value);
      }

      setConnected(true);

      setStatus("Mit Wetterstation verbunden");

    } catch (error) {

      console.log("Bluetooth Verbindungsfehler:", error);

      notificationRef.current?.remove();

      disconnectRef.current?.remove();

      deviceRef.current = null;

      setConnected(false);

      setStatus("Verbindung fehlgeschlagen");

      Alert.alert(
        "Verbindung fehlgeschlagen",
        "Der ESP32 konnte nicht verbunden werden. Prüfe, ob deine Wetterstation eingeschaltet ist."
      );

      try {

        await manager.cancelDeviceConnection(deviceId);

      } catch {
        // Verbindung eventuell bereits getrennt
      }

    } finally {

      setBusy(false);
    }
  }

  // ==========================================================
  // 11. ESP32 SUCHEN
  // ==========================================================

  async function scanForDevice() {

    const manager = managerRef.current;

    if (!manager || busy || connected) return;

    if (bluetoothState !== State.PoweredOn) {

      Alert.alert(
        "Bluetooth nicht bereit",
        "Bitte aktiviere Bluetooth auf deinem iPhone."
      );

      return;
    }

    foundDeviceRef.current = false;

    setBusy(true);

    setStatus("Suche ESP32 Wetterstation...");

    try {

      await manager.stopDeviceScan();

      await manager.startDeviceScan(
        null,
        { allowDuplicates: false },
        (error, device) => {

          if (!mountedRef.current) return;

          if (error) {

            console.log("Scan Fehler:", error.message);

            void manager.stopDeviceScan();

            setBusy(false);

            setStatus("Bluetooth-Suchfehler");

            return;
          }

          if (!device || foundDeviceRef.current) return;

          // Gerätenamen überprüfen

          const name =
            (device.name || "").toLowerCase();

          const correctName =
            name === DEVICE_NAME.toLowerCase();

          // Alternativ UUID überprüfen

          const correctService =
            device.serviceUUIDs?.some(uuid => {

              return uuid.replace(/-/g, "").toLowerCase() ===
                SERVICE_UUID.replace(/-/g, "").toLowerCase();

            }) ?? false;

          if (correctName || correctService) {

            foundDeviceRef.current = true;

            if (scanTimerRef.current) {

              clearTimeout(scanTimerRef.current);

              scanTimerRef.current = null;
            }

            void manager.stopDeviceScan();

            setStatus("Wetterstation gefunden!");

            void connectToDevice(device.id);
          }
        }
      );

      // Nach 15 Sekunden abbrechen

      scanTimerRef.current = setTimeout(() => {

        if (!foundDeviceRef.current) {

          void manager.stopDeviceScan();

          if (mountedRef.current) {

            setBusy(false);

            setStatus("Wetterstation nicht gefunden");

            Alert.alert(
              "Nicht gefunden",
              "ESP32 Wetterstation wurde nicht gefunden. Prüfe, ob der ESP32 eingeschaltet ist und Bluetooth gestartet wurde."
            );
          }
        }

      }, 15000);

    } catch (error) {

      console.log("Scan Startfehler:", error);

      setBusy(false);

      setStatus("Bluetooth-Suchfehler");
    }
  }

  // ==========================================================
  // 12. VERBINDUNG TRENNEN
  // ==========================================================

  async function disconnectDevice() {

    const manager = managerRef.current;

    const device = deviceRef.current;

    notificationRef.current?.remove();

    notificationRef.current = null;

    deviceRef.current = null;

    setConnected(false);

    setStatus("Getrennt");

    if (device && manager) {

      try {

        await manager.cancelDeviceConnection(device.id);

      } catch (error) {

        console.log("Trennen:", error);
      }
    }
  }

  // ==========================================================
  // 13. WETTERWERTE
  // ==========================================================

  const updatedTime = weather.updatedAt

    ? weather.updatedAt.toLocaleTimeString("de-DE", {
        hour: "2-digit",
        minute: "2-digit",
      })

    : "Noch keine Daten";

  // ==========================================================
  // 14. OBERFLÄCHE
  // ==========================================================

  return (

    <SafeAreaView style={styles.safeArea}>

      <StatusBar barStyle="light-content" />

      <ScrollView
        contentContainerStyle={styles.container}
        showsVerticalScrollIndicator={false}
      >

        {/* KOPFZEILE */}

        <View style={styles.header}>

          <View>

            <Text style={styles.eyebrow}>
              DEINE WETTERSTATION
            </Text>

            <Text style={styles.title}>
              {weather.location}
            </Text>

            <Text style={styles.subtitle}>
              Deine Wetterdaten auf einen Blick
            </Text>

          </View>

          <View
            style={[
              styles.statusDot,
              connected
                ? styles.statusConnected
                : styles.statusDisconnected,
            ]}
          />

        </View>

        {/* HAUPTWETTER */}

        <View style={styles.heroCard}>

          <Text style={styles.cardEyebrow}>
            AKTUELLES WETTER
          </Text>

          <Text style={styles.weatherIcon}>
            {getWeatherIcon(weather.condition)}
          </Text>

          <Text style={styles.temperature}>
            {formatNumber(weather.temperature)}°
          </Text>

          <Text style={styles.condition}>
            {weather.condition}
          </Text>

          <Text style={styles.feelsLike}>
            Gefühlt wie {formatNumber(weather.feelsLike)} °C
          </Text>

          <View style={styles.divider} />

          <Text style={styles.cardFooter}>
            📍 {weather.location}
          </Text>

        </View>

        {/* WETTERDETAILS */}

        <Text style={styles.sectionTitle}>
          Wetterdetails
        </Text>

        <View style={styles.grid}>

          <WeatherCard
            icon="💧"
            label="Luftfeuchtigkeit"
            value={weather.humidity !== undefined
              ? `${formatNumber(weather.humidity, 0)} %`
              : "–"}
            description="Relative Feuchtigkeit"
          />

          <WeatherCard
            icon="💨"
            label="Windgeschwindigkeit"
            value={weather.windSpeed !== undefined
              ? `${formatNumber(weather.windSpeed, 0)} km/h`
              : "–"}
            description="Aktueller Wind"
          />

          <WeatherCard
            icon="🌧️"
            label="Niederschlag"
            value={weather.precipitation !== undefined
              ? `${formatNumber(weather.precipitation)} mm`
              : "–"}
            description="Aktueller Niederschlag"
          />

          <WeatherCard
            icon="🌡️"
            label="Gefühlte Temperatur"
            value={weather.feelsLike !== undefined
              ? `${formatNumber(weather.feelsLike)} °C`
              : "–"}
            description="Gefühlte Temperatur"
          />

        </View>

        {/* BLUETOOTH VERBINDUNG */}

        <Text style={styles.sectionTitle}>
          Bluetooth-Verbindung
        </Text>

        <View style={styles.connectionCard}>

          <View style={styles.connectionTop}>

            <View style={styles.bluetoothIcon}>
              <Text style={styles.bluetoothSymbol}>
                ᛒ
              </Text>
            </View>

            <View style={styles.connectionText}>

              <Text style={styles.connectionTitle}>
                ESP32 Wetterstation
              </Text>

              <Text style={styles.connectionStatus}>
                {bluetoothState === State.PoweredOn
                  ? status
                  : "Bluetooth nicht aktiv"}
              </Text>

            </View>

            <View
              style={[
                styles.connectionBadge,
                connected
                  ? styles.badgeConnected
                  : styles.badgeDisconnected,
              ]}
            >

              <Text style={styles.badgeText}>
                {connected ? "ONLINE" : "OFFLINE"}
              </Text>

            </View>

          </View>

          <Pressable
            onPress={() => {
              if (connected) {
                void disconnectDevice();
              } else {
                void scanForDevice();
              }
            }}
            disabled={busy}
            style={({ pressed }) => [
              styles.connectButton,
              connected && styles.disconnectButton,
              busy && styles.disabledButton,
              pressed && !busy && styles.pressedButton,
            ]}
          >

            {busy ? (

              <ActivityIndicator color="#081321" />

            ) : (

              <Text style={styles.connectButtonText}>
                {connected
                  ? "Verbindung trennen"
                  : "Mit Wetterstation verbinden"}
              </Text>

            )}

          </Pressable>

          <Text style={styles.lastUpdated}>
            Letzte Aktualisierung: {updatedTime}
          </Text>

        </View>

        {/* FOOTER */}

        <Text style={styles.footer}>
          WETTERSTATION ALT MADLITZ
        </Text>

        <Text style={styles.footerSmall}>
          Bluetooth Low Energy
        </Text>

      </ScrollView>

    </SafeAreaView>
  );
}

// ============================================================
// 15. WETTERKARTE
// ============================================================

function WeatherCard({
  icon,
  label,
  value,
  description,
}: {
  icon: string;
  label: string;
  value: string;
  description: string;
}) {

  return (

    <View style={styles.infoCard}>

      <Text style={styles.infoIcon}>
        {icon}
      </Text>

      <Text style={styles.infoLabel}>
        {label}
      </Text>

      <Text style={styles.infoValue}>
        {value}
      </Text>

      <Text style={styles.infoDescription}>
        {description}
      </Text>

    </View>
  );
}

// ============================================================
// 16. DESIGN
// ============================================================

const styles = StyleSheet.create({

  safeArea: {
    flex: 1,
    backgroundColor: "#081321",
  },

  container: {
    padding: 22,
    paddingBottom: 45,
  },

  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 16,
    marginBottom: 26,
  },

  eyebrow: {
    color: "#93A8C6",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 2,
  },

  title: {
    color: "#FFFFFF",
    fontSize: 30,
    fontWeight: "800",
    marginTop: 5,
  },

  subtitle: {
    color: "#91A1B8",
    fontSize: 13,
    marginTop: 5,
  },

  statusDot: {
    width: 13,
    height: 13,
    borderRadius: 20,
  },

  statusConnected: {
    backgroundColor: "#38D99B",
  },

  statusDisconnected: {
    backgroundColor: "#E5A33B",
  },

  heroCard: {
    backgroundColor: "#172A43",
    borderRadius: 28,
    padding: 25,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#29405D",
  },

  cardEyebrow: {
    color: "#93A8C6",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 2,
  },

  weatherIcon: {
    fontSize: 76,
    marginTop: 15,
    marginBottom: 1,
  },

  temperature: {
    color: "#FFFFFF",
    fontSize: 72,
    fontWeight: "300",
  },

  condition: {
    color: "#FFFFFF",
    fontSize: 19,
    fontWeight: "600",
  },

  feelsLike: {
    color: "#A6B6CE",
    fontSize: 13,
    marginTop: 7,
  },

  divider: {
    height: 1,
    width: "100%",
    backgroundColor: "#334963",
    marginVertical: 20,
  },

  cardFooter: {
    color: "#C1CEE0",
    fontSize: 13,
  },

  sectionTitle: {
    color: "#FFFFFF",
    fontSize: 19,
    fontWeight: "700",
    marginTop: 29,
    marginBottom: 15,
  },

  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    rowGap: 12,
  },

  infoCard: {
    backgroundColor: "#142238",
    borderColor: "#263B56",
    borderWidth: 1,
    width: "48%",
    minHeight: 155,
    borderRadius: 20,
    padding: 16,
  },

  infoIcon: {
    fontSize: 25,
    marginBottom: 13,
  },

  infoLabel: {
    color: "#9EADC4",
    fontSize: 12,
  },

  infoValue: {
    color: "#FFFFFF",
    fontSize: 23,
    fontWeight: "700",
    marginTop: 8,
  },

  infoDescription: {
    color: "#778BA7",
    fontSize: 10,
    marginTop: 5,
  },

  connectionCard: {
    backgroundColor: "#142238",
    borderColor: "#263B56",
    borderWidth: 1,
    borderRadius: 22,
    padding: 18,
  },

  connectionTop: {
    flexDirection: "row",
    alignItems: "center",
  },

  bluetoothIcon: {
    width: 46,
    height: 46,
    borderRadius: 15,
    backgroundColor: "#174B87",
    justifyContent: "center",
    alignItems: "center",
  },

  bluetoothSymbol: {
    fontSize: 28,
    color: "#FFFFFF",
  },

  connectionText: {
    flex: 1,
    marginLeft: 12,
  },

  connectionTitle: {
    color: "#FFFFFF",
    fontWeight: "700",
    fontSize: 14,
  },

  connectionStatus: {
    color: "#9EADC4",
    fontSize: 11,
    marginTop: 5,
  },

  connectionBadge: {
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },

  badgeConnected: {
    backgroundColor: "#174D40",
  },

  badgeDisconnected: {
    backgroundColor: "#51402A",
  },

  badgeText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#FFFFFF",
  },

  connectButton: {
    backgroundColor: "#F6C768",
    height: 52,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 22,
  },

  disconnectButton: {
    backgroundColor: "#D77979",
  },

  disabledButton: {
    opacity: 0.6,
  },

  pressedButton: {
    opacity: 0.75,
  },

  connectButtonText: {
    color: "#081321",
    fontWeight: "800",
    fontSize: 14,
  },

  lastUpdated: {
    color: "#8294AE",
    textAlign: "center",
    fontSize: 11,
    marginTop: 15,
  },

  footer: {
    color: "#8394AD",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 2,
    textAlign: "center",
    marginTop: 35,
  },

  footerSmall: {
    color: "#596D87",
    fontSize: 10,
    textAlign: "center",
    marginTop: 7,
  },

});
