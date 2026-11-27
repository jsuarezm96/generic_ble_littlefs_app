import { useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';

import type { DeviceConfig } from '../core/config';
import type { ActiveConfig } from '../storage/configStore';
import { importConfig, resetConfig } from '../storage/configStore';
import { Banner, Button, Card, Header, styles } from '../ui/ui';

const OPS: [keyof DeviceConfig['operations'], string][] = [
  ['info', 'Información de la flash'],
  ['list', 'Listar carpetas'],
  ['read', 'Descargar'],
  ['cancel', 'Cancelar transferencia'],
  ['delete', 'Borrar'],
  ['mkdir', 'Crear carpeta'],
  ['rename', 'Renombrar'],
  ['write', 'Subir archivos'],
];

function Row({ k, v }: { k: string; v: string }) {
  return (
    <View style={{ marginBottom: 4 }}>
      <Text style={styles.muted}>{k}</Text>
      <Text style={styles.mono} selectable>
        {v}
      </Text>
    </View>
  );
}

/* Configuracion activa y carga de otro .json desde el movil. */
export function ConfigScreen({
  active,
  onChanged,
  onBack,
}: {
  active: ActiveConfig;
  onChanged: () => void;
  onBack: () => void;
}) {
  const [errors, setErrors] = useState<string[] | null>(active.customErrors);
  const { config: c } = active;

  const load = async () => {
    try {
      const r = await importConfig();
      if (!r) return;
      if (!r.ok) {
        setErrors(r.errors);
        return;
      }
      setErrors(null);
      onChanged();
      Alert.alert('Configuración cargada', r.config.name);
    } catch (e) {
      setErrors([(e as Error).message]);
    }
  };

  const reset = () =>
    Alert.alert('Volver a la de fábrica', 'Se borra la configuración cargada en el móvil.', [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Restablecer',
        style: 'destructive',
        onPress: () => {
          resetConfig();
          setErrors(null);
          onChanged();
        },
      },
    ]);

  return (
    <View style={styles.screen}>
      <Header title="Configuración" subtitle={c.name} onBack={onBack} />
      {errors && (
        <Banner
          kind="error"
          text={`El .json no es válido${active.customErrors ? ' (se usa el de fábrica)' : ''}:\n• ${errors.join('\n• ')}`}
          onClose={() => setErrors(null)}
        />
      )}
      <ScrollView contentContainerStyle={{ gap: 12 }}>
        <Card>
          <Row k="Origen" v={active.source === 'custom' ? 'Cargada en el móvil' : 'De fábrica (config/device.json)'} />
          <Row k="Filtro de escaneo: nombre empieza por" v={c.scan.namePrefixes.join(', ') || '—'} />
          <Row k="Filtro de escaneo: servicios" v={c.scan.serviceUuids.join('\n') || '—'} />
          <Row k="Filtro de escaneo: fabricante" v={c.scan.manufacturerIds.map((m) => `0x${m.toString(16).padStart(4, '0')}`).join(', ') || '—'} />
          <Row k="Servicio" v={c.gatt.service} />
          <Row k="Control (escritura)" v={`${c.gatt.control.uuid} (${c.gatt.control.write})`} />
          <Row k="Respuestas (notify)" v={c.gatt.response.uuid} />
          <Row k="Datos (notify)" v={c.gatt.data?.uuid ?? '— (datos en mensajes de respuesta)'} />
          <Row k="MTU pedida · orden de bytes" v={`${c.connection.mtu} · ${c.byteOrder}-endian`} />
          <Row k="Integridad" v={c.fs.integrity} />
        </Card>
        <Card>
          <Text style={[styles.text, { fontWeight: '600', marginBottom: 6 }]}>Operaciones</Text>
          {OPS.map(([k, label]) => (
            <Text key={k} style={styles.text}>
              {c.operations[k] ? '✓' : '✗'} {label}
            </Text>
          ))}
        </Card>
        <Button title="Cargar .json desde el móvil" onPress={() => void load()} />
        {active.source === 'custom' && <Button title="Volver a la de fábrica" variant="secondary" onPress={reset} />}
      </ScrollView>
    </View>
  );
}
