import { useCallback, useState } from 'react';
import { Alert, FlatList, Text, View } from 'react-native';

import { formatBytes } from '../core/bytes';
import { type LocalFile, deleteDownload, listDownloads, shareDownload } from '../storage/downloads';
import { Banner, Button, Card, Header, styles } from '../ui/ui';

/* Lo descargado al movil, sin necesidad de conectar el sensor. */
export function DownloadsScreen({ onBack }: { onBack: () => void }) {
  const [files, setFiles] = useState<LocalFile[]>(() => listDownloads());
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => setFiles(listDownloads()), []);

  const remove = (f: LocalFile) =>
    Alert.alert('Borrar del móvil', `¿Borrar ${f.device}${f.path}? En el sensor no se toca.`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Borrar',
        style: 'destructive',
        onPress: () => {
          deleteDownload(f);
          reload();
        },
      },
    ]);

  return (
    <View style={styles.screen}>
      <Header title="Descargas" subtitle={`${files.length} archivos en el móvil`} onBack={onBack} />
      {error && <Banner kind="error" text={error} onClose={() => setError(null)} />}
      <FlatList
        data={files}
        keyExtractor={(f) => f.uri}
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: 6 }}
        ListEmptyComponent={<Text style={[styles.muted, { textAlign: 'center', marginTop: 24 }]}>Aún no hay nada descargado.</Text>}
        renderItem={({ item }) => (
          <Card style={[styles.row, { paddingVertical: 10 }]}>
            <View style={{ flex: 1 }}>
              <Text style={styles.text} numberOfLines={1}>
                {item.path}
              </Text>
              <Text style={styles.muted}>
                {item.device} · {formatBytes(item.size)}
              </Text>
            </View>
            <Button small title="Compartir" onPress={() => void shareDownload(item).catch((e: Error) => setError(e.message))} />
            <Button small variant="danger" title="Borrar" onPress={() => remove(item)} />
          </Card>
        )}
      />
    </View>
  );
}
