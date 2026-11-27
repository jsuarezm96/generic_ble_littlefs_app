import { useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, ScrollView, Text, View } from 'react-native';

import { formatBytes } from '../core/bytes';
import type { DeviceConfig } from '../core/config';
import type { FsEntry } from '../core/fsClient';
import { validName } from '../core/paths';
import type { DeviceApi } from '../hooks/useDevice';
import { isDownloaded, shareDownload } from '../storage/downloads';
import { Banner, Button, Card, Header, ProgressBar, TextPrompt, colors, styles } from '../ui/ui';

function formatTime(s: number | null): string {
  if (s === null) return '';
  if (s < 60) return `${Math.ceil(s)} s`;
  return `${Math.floor(s / 60)} min ${Math.ceil(s % 60)} s`;
}

export function FilesScreen({ config, dev }: { config: DeviceConfig; dev: DeviceApi }) {
  const [prompt, setPrompt] = useState<{ kind: 'mkdir' } | { kind: 'rename'; entry: FsEntry } | null>(null);
  const [showLog, setShowLog] = useState(false);
  const sup = dev.supports;
  const atRoot = dev.cwd === config.fs.root;
  const locked = dev.busy || dev.phase !== 'connected';
  const deviceName = dev.device?.name ?? '';

  const confirmDelete = (e: FsEntry) =>
    Alert.alert(
      e.isDir ? 'Borrar carpeta' : 'Borrar archivo',
      `¿Borrar ${e.path} del sensor? No se puede deshacer.${
        !e.isDir && !isDownloaded(deviceName, e.path, config.fs.separator) ? '\n\nNo está descargado en el móvil.' : ''
      }`,
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Borrar', style: 'destructive', onPress: () => void dev.remove(e) },
      ],
    );

  const download = async (e: FsEntry) => {
    const saved = await dev.download(e);
    if (saved) {
      Alert.alert('Descargado', `${e.path}\n${formatBytes(saved.size)}`, [
        { text: 'Cerrar', style: 'cancel' },
        { text: 'Compartir', onPress: () => void shareDownload(saved).catch((err: Error) => Alert.alert('Error', err.message)) },
      ]);
    }
  };

  const actions = (e: FsEntry) => {
    const buttons: { text: string; style?: 'cancel' | 'destructive'; onPress?: () => void }[] = [];
    if (!e.isDir && sup?.read) buttons.push({ text: 'Descargar', onPress: () => void download(e) });
    if (sup?.rename) buttons.push({ text: 'Renombrar', onPress: () => setPrompt({ kind: 'rename', entry: e }) });
    if (sup?.delete) buttons.push({ text: 'Borrar', style: 'destructive', onPress: () => confirmDelete(e) });
    buttons.push({ text: 'Cancelar', style: 'cancel' });
    const extra = Object.entries(e.extra)
      .map(([k, v]) => `${k}: ${v instanceof Uint8Array ? `${v.length} bytes` : v}`)
      .join('\n');
    Alert.alert(e.name, `${e.path}${e.isDir ? '' : `\n${formatBytes(e.size)}`}${extra ? `\n${extra}` : ''}`, buttons);
  };

  const t = dev.transfer;
  const used = dev.info?.usedBytes ?? null;
  const total = dev.info?.totalBytes ?? null;

  return (
    <View style={styles.screen}>
      <Header
        title={deviceName}
        subtitle={`${dev.phase === 'reconnecting' ? 'Reconectando… · ' : ''}MTU ${dev.mtu ?? '?'}`}
        onBack={() => void dev.disconnect()}
        right={<Button small variant="secondary" title={showLog ? 'Archivos' : 'Registro'} onPress={() => setShowLog(!showLog)} />}
      />

      {dev.error && <Banner kind="error" text={dev.error} onClose={dev.clearError} />}
      {dev.notice && <Banner kind="ok" text={dev.notice} onClose={dev.clearNotice} />}

      {total !== null && used !== null && total > 0 && (
        <Card style={{ gap: 6 }}>
          <Text style={styles.muted}>
            Flash: {formatBytes(used)} usados de {formatBytes(total)} ({formatBytes(total - used)} libres)
          </Text>
          <ProgressBar value={used / total} />
        </Card>
      )}

      {t && (
        <Card style={{ gap: 6 }}>
          <Text style={styles.text} numberOfLines={1}>
            {t.kind === 'download' ? 'Descargando' : 'Subiendo'} {t.path}
          </Text>
          <ProgressBar value={t.total ? t.done / t.total : 0} />
          <Text style={styles.muted}>
            {formatBytes(t.done)} / {formatBytes(t.total)}
            {t.bytesPerSecond ? ` · ${formatBytes(Math.round(t.bytesPerSecond))}/s` : ''}
            {t.remainingS !== null ? ` · quedan ${formatTime(t.remainingS)}` : ''}
          </Text>
          <Button
            small
            variant="secondary"
            title={t.cancelling ? 'Cancelando…' : 'Cancelar'}
            disabled={t.cancelling}
            onPress={() => void dev.cancelTransfer()}
          />
        </Card>
      )}

      {showLog ? (
        <Card style={{ flex: 1, padding: 8 }}>
          <View style={[styles.row, { justifyContent: 'space-between', marginBottom: 6 }]}>
            <Text style={styles.muted}>Mensajes con el sensor (hex)</Text>
            <Button small variant="secondary" title="Borrar" onPress={dev.clearLog} />
          </View>
          <ScrollView>
            {dev.log.map((l, i) => (
              <Text
                key={i}
                style={[styles.mono, { color: l.dir === 'tx' ? colors.primary : l.dir === 'info' ? colors.textMuted : colors.text }]}
              >
                {l.dir === 'tx' ? '→ ' : l.dir === 'rx' ? '← ' : '· '}
                {l.text}
              </Text>
            ))}
          </ScrollView>
        </Card>
      ) : (
        <>
          <View style={[styles.row, { justifyContent: 'space-between' }]}>
            <Text style={[styles.text, { fontWeight: '600', flex: 1 }]} numberOfLines={1}>
              {dev.cwd}
            </Text>
            {dev.listing && <ActivityIndicator color={colors.primary} />}
          </View>
          <View style={styles.wrap}>
            {!atRoot && <Button small variant="secondary" title="‹ Subir nivel" disabled={locked} onPress={() => void dev.goUp()} />}
            <Button small variant="secondary" title="Actualizar" disabled={locked} onPress={() => void dev.refresh()} />
            {sup?.mkdir && <Button small variant="secondary" title="Nueva carpeta" disabled={locked} onPress={() => setPrompt({ kind: 'mkdir' })} />}
            {sup?.write && <Button small variant="secondary" title="Subir archivo" disabled={locked} onPress={() => void dev.upload()} />}
          </View>

          <FlatList
            data={dev.entries}
            keyExtractor={(e) => e.path}
            style={{ flex: 1 }}
            contentContainerStyle={{ gap: 6, paddingBottom: 8 }}
            ListEmptyComponent={
              !dev.listing ? <Text style={[styles.muted, { textAlign: 'center', marginTop: 24 }]}>Carpeta vacía</Text> : undefined
            }
            renderItem={({ item }) => {
              const local = !item.isDir && isDownloaded(deviceName, item.path, config.fs.separator);
              return (
                <Pressable
                  disabled={locked}
                  onPress={() => (item.isDir ? void dev.openDir(item) : actions(item))}
                  onLongPress={() => actions(item)}
                >
                  {({ pressed }) => (
                    <Card style={[styles.row, { opacity: pressed ? 0.7 : 1, paddingVertical: 10 }]}>
                      <Text style={{ fontSize: 22 }}>{item.isDir ? '📁' : '📄'}</Text>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.text} numberOfLines={1}>
                          {item.name}
                        </Text>
                        <Text style={styles.muted}>
                          {item.isDir ? 'Carpeta' : formatBytes(item.size)}
                          {local ? ' · en el móvil' : ''}
                        </Text>
                      </View>
                      {!item.isDir && sup?.read && (
                        <Button small title="Descargar" disabled={locked} onPress={() => void download(item)} />
                      )}
                    </Card>
                  )}
                </Pressable>
              );
            }}
          />
        </>
      )}

      <TextPrompt
        key={prompt?.kind === 'rename' ? prompt.entry.path : (prompt?.kind ?? 'none')}
        visible={prompt !== null}
        title={prompt?.kind === 'rename' ? `Renombrar ${prompt.entry.name}` : 'Nueva carpeta'}
        initial={prompt?.kind === 'rename' ? prompt.entry.name : ''}
        confirm={prompt?.kind === 'rename' ? 'Renombrar' : 'Crear'}
        validate={(v) => validName(v, config.fs.separator)}
        onCancel={() => setPrompt(null)}
        onSubmit={(v) => {
          const p = prompt;
          setPrompt(null);
          if (p?.kind === 'rename') void dev.rename(p.entry, v);
          else void dev.mkdir(v);
        }}
      />
    </View>
  );
}
