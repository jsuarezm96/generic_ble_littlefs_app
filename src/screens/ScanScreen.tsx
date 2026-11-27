import { useState } from 'react';
import { FlatList, Pressable, Switch, Text, View } from 'react-native';
import { State } from 'react-native-ble-plx';

import type { DeviceConfig } from '../core/config';
import type { FoundDevice, useScanner } from '../hooks/useScanner';
import { Banner, Button, Card, Header, colors, styles } from '../ui/ui';

function rssiBars(rssi: number | null): string {
  if (rssi === null) return '';
  if (rssi > -60) return '▂▄▆█';
  if (rssi > -70) return '▂▄▆';
  if (rssi > -80) return '▂▄';
  return '▂';
}

export function ScanScreen({
  config,
  scanner,
  connecting,
  onConnect,
  onOpenDownloads,
  onOpenConfig,
  errorOverride,
  notice,
  onClearMessages,
}: {
  config: DeviceConfig;
  scanner: ReturnType<typeof useScanner>;
  connecting: string | null;
  onConnect: (d: FoundDevice) => void;
  onOpenDownloads: () => void;
  onOpenConfig: () => void;
  /* Error o aviso de la conexion (p. ej. al perderla). */
  errorOverride: string | null;
  notice: string | null;
  onClearMessages: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const { scanning, devices, error, waitMs, bleState } = scanner;
  const visible = showAll ? devices : devices.filter((d) => d.matches);
  const hidden = devices.length - devices.filter((d) => d.matches).length;

  return (
    <View style={styles.screen}>
      <Header title="BLE File Manager" subtitle={config.name} />

      {bleState !== State.PoweredOn && bleState !== State.Unknown && (
        <Banner kind="error" text={bleState === State.Unauthorized ? 'La app no tiene permiso de Bluetooth.' : 'Enciende el Bluetooth.'} />
      )}
      {error && <Banner kind="error" text={error} />}
      {errorOverride && <Banner kind="error" text={errorOverride} onClose={onClearMessages} />}
      {notice && <Banner kind="ok" text={notice} onClose={onClearMessages} />}
      {waitMs !== null && (
        <Text style={styles.muted}>Android limita los escaneos seguidos: empieza en {Math.ceil(waitMs / 1000)} s…</Text>
      )}

      <View style={styles.row}>
        <Button
          title={scanning ? 'Parar' : 'Buscar sensores'}
          variant={scanning ? 'secondary' : 'primary'}
          onPress={scanning ? scanner.stopScan : () => void scanner.startScan()}
          disabled={!!connecting}
          style={{ flex: 1 }}
        />
      </View>

      {config.scan.allowShowAll && (
        <View style={[styles.row, { justifyContent: 'space-between' }]}>
          <Text style={styles.muted}>
            Mostrar todos{hidden > 0 && !showAll ? ` (${hidden} ocultos por el filtro)` : ''}
          </Text>
          <Switch value={showAll} onValueChange={setShowAll} />
        </View>
      )}

      <FlatList
        data={visible}
        keyExtractor={(d) => d.id}
        contentContainerStyle={{ gap: 8, paddingBottom: 8 }}
        style={{ flex: 1 }}
        ListEmptyComponent={
          <Text style={[styles.muted, { textAlign: 'center', marginTop: 24 }]}>
            {scanning ? 'Buscando…' : 'Pulsa "Buscar sensores". Si no aparece, acércalo y comprueba que anuncia.'}
          </Text>
        }
        renderItem={({ item }) => (
          <Pressable onPress={() => onConnect(item)} disabled={!!connecting}>
            {({ pressed }) => (
              <Card style={{ opacity: pressed ? 0.7 : connecting && connecting !== item.id ? 0.5 : 1 }}>
                <View style={[styles.row, { justifyContent: 'space-between' }]}>
                  <Text style={[styles.text, { fontWeight: '600', flex: 1 }]} numberOfLines={1}>
                    {item.name ?? 'Sin nombre'}
                  </Text>
                  <Text style={{ color: colors.primary }}>
                    {rssiBars(item.rssi)} {item.rssi ?? ''} dBm
                  </Text>
                </View>
                <Text style={styles.muted}>{item.id}</Text>
                {!item.matches && <Text style={[styles.muted, { color: colors.warn }]}>No cumple el filtro de la configuración</Text>}
                {connecting === item.id && <Text style={[styles.muted, { color: colors.primary }]}>Conectando…</Text>}
              </Card>
            )}
          </Pressable>
        )}
      />

      <View style={styles.row}>
        <Button title="Descargas" variant="secondary" onPress={onOpenDownloads} style={{ flex: 1 }} />
        <Button title="Configuración" variant="secondary" onPress={onOpenConfig} style={{ flex: 1 }} />
      </View>
    </View>
  );
}
