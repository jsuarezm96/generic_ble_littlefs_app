import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import type { DeviceConfig } from './src/core/config';
import { useDevice } from './src/hooks/useDevice';
import { useScanner } from './src/hooks/useScanner';
import { ConfigScreen } from './src/screens/ConfigScreen';
import { DownloadsScreen } from './src/screens/DownloadsScreen';
import { FilesScreen } from './src/screens/FilesScreen';
import { ScanScreen } from './src/screens/ScanScreen';
import { type ActiveConfig, loadActiveConfig } from './src/storage/configStore';
import { colors } from './src/ui/ui';

export default function App() {
  const [active, setActive] = useState<ActiveConfig>(() => loadActiveConfig());
  // Configuracion nueva: se rehacen escaner y conexion desde cero.
  const [generation, setGeneration] = useState(0);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
        <Main
          key={generation}
          active={active}
          onConfigChanged={() => {
            setActive(loadActiveConfig());
            setGeneration((g) => g + 1);
          }}
        />
        <StatusBar style="dark" />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function Main({ active, onConfigChanged }: { active: ActiveConfig; onConfigChanged: () => void }) {
  const config: DeviceConfig = active.config;
  const scanner = useScanner(config);
  const dev = useDevice(config);
  const [page, setPage] = useState<'scan' | 'downloads' | 'config'>('scan');

  if (page === 'downloads') return <DownloadsScreen onBack={() => setPage('scan')} />;
  if (page === 'config') {
    return <ConfigScreen active={active} onChanged={onConfigChanged} onBack={() => setPage('scan')} />;
  }
  if (dev.device && dev.phase !== 'idle' && dev.phase !== 'connecting') {
    return <FilesScreen config={config} dev={dev} />;
  }
  return (
    <ScanScreen
      config={config}
      scanner={scanner}
      connecting={dev.phase === 'connecting' ? (dev.device?.id ?? null) : null}
      onConnect={(d) => {
        scanner.stopScan();
        void dev.connect(d);
      }}
      onOpenDownloads={() => {
        scanner.stopScan();
        setPage('downloads');
      }}
      onOpenConfig={() => {
        scanner.stopScan();
        setPage('config');
      }}
      errorOverride={dev.error}
      notice={dev.notice}
      onClearMessages={() => {
        dev.clearError();
        dev.clearNotice();
      }}
    />
  );
}
