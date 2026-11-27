import { useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';

export const colors = {
  background: '#F2F5F8',
  surface: '#FFFFFF',
  text: '#0F1F2E',
  textMuted: '#5B6B7B',
  border: '#DCE3EA',
  primary: '#0B7A94',
  primaryText: '#FFFFFF',
  ok: '#1E8E4E',
  okBg: '#E6F4EC',
  warn: '#C77700',
  danger: '#C0392B',
  dangerBg: '#FBEAEA',
};

type Variant = 'primary' | 'secondary' | 'danger';

export function Button({
  title,
  onPress,
  variant = 'primary',
  disabled,
  loading,
  style,
  small,
}: {
  title: string;
  onPress: () => void;
  variant?: Variant;
  disabled?: boolean;
  loading?: boolean;
  style?: ViewStyle;
  small?: boolean;
}) {
  const off = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={off}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        variant === 'secondary' && styles.buttonSecondary,
        variant === 'danger' && styles.buttonDanger,
        off && styles.disabled,
        pressed && styles.pressed,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={variant === 'secondary' ? colors.primary : colors.primaryText} />
      ) : (
        <Text
          style={[
            styles.buttonText,
            small && styles.buttonTextSmall,
            variant === 'secondary' && { color: colors.primary },
          ]}
        >
          {title}
        </Text>
      )}
    </Pressable>
  );
}

export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Banner({ text, kind, onClose }: { text: string; kind: 'error' | 'ok'; onClose?: () => void }) {
  return (
    <Pressable
      onPress={onClose}
      style={[styles.banner, { backgroundColor: kind === 'error' ? colors.dangerBg : colors.okBg }]}
    >
      <Text style={{ color: kind === 'error' ? colors.danger : colors.ok }}>{text}</Text>
    </Pressable>
  );
}

export function ProgressBar({ value }: { value: number | null }) {
  return (
    <View style={styles.track}>
      <View style={[styles.fill, { width: `${Math.round(Math.min(1, Math.max(0, value ?? 0)) * 100)}%` }]} />
    </View>
  );
}

export function Header({ title, subtitle, onBack, right }: { title: string; subtitle?: string; onBack?: () => void; right?: React.ReactNode }) {
  return (
    <View style={styles.header}>
      {onBack && (
        <Pressable onPress={onBack} hitSlop={12} style={styles.back}>
          <Text style={styles.backText}>‹</Text>
        </Pressable>
      )}
      <View style={{ flex: 1 }}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right}
    </View>
  );
}

/* Pide un texto (Alert.prompt solo existe en iOS). */
export function TextPrompt({
  visible,
  title,
  initial = '',
  confirm = 'Aceptar',
  validate,
  onSubmit,
  onCancel,
}: {
  visible: boolean;
  title: string;
  initial?: string;
  confirm?: string;
  validate?: (v: string) => string | null;
  onSubmit: (v: string) => void;
  onCancel: () => void;
}) {
  // Para empezar con otro texto, cambiar la key del componente.
  const [value, setValue] = useState(initial);
  const problem = validate?.(value) ?? null;
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.modalBg}>
        <View style={styles.modal}>
          <Text style={styles.modalTitle}>{title}</Text>
          <TextInput
            value={value}
            onChangeText={setValue}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
            onSubmitEditing={() => !problem && onSubmit(value)}
          />
          {problem && value ? <Text style={{ color: colors.danger, marginBottom: 8 }}>{problem}</Text> : null}
          <View style={styles.row}>
            <Button title="Cancelar" variant="secondary" onPress={onCancel} style={{ flex: 1 }} />
            <Button title={confirm} disabled={!!problem} onPress={() => onSubmit(value)} style={{ flex: 1 }} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, gap: 12 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: {
    backgroundColor: colors.primary,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
  },
  buttonSmall: { paddingVertical: 6, paddingHorizontal: 10, minHeight: 34, borderRadius: 8 },
  buttonSecondary: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.primary },
  buttonDanger: { backgroundColor: colors.danger },
  buttonText: { color: colors.primaryText, fontWeight: '600', fontSize: 15 },
  buttonTextSmall: { fontSize: 13 },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.75 },
  card: { backgroundColor: colors.surface, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: colors.border },
  banner: { padding: 12, borderRadius: 8 },
  track: { height: 8, backgroundColor: colors.border, borderRadius: 4, overflow: 'hidden' },
  fill: { height: 8, backgroundColor: colors.primary },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  back: { paddingRight: 4 },
  backText: { fontSize: 34, lineHeight: 36, color: colors.primary },
  title: { fontSize: 22, fontWeight: '700', color: colors.text },
  subtitle: { color: colors.textMuted, fontSize: 13 },
  text: { color: colors.text, fontSize: 15 },
  muted: { color: colors.textMuted, fontSize: 13 },
  mono: { fontFamily: 'monospace', fontSize: 11, color: colors.text },
  modalBg: { flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: 24 },
  modal: { backgroundColor: colors.surface, borderRadius: 14, padding: 18, gap: 10 },
  modalTitle: { fontSize: 17, fontWeight: '600', color: colors.text },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    padding: 10,
    fontSize: 16,
    color: colors.text,
  },
});
