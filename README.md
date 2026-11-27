# BLE File Manager

App Android/iOS (Expo SDK 58 + React Native + `react-native-ble-plx`) para
gestionar el sistema de archivos (LittleFS u otro) de un sensor externo por
Bluetooth LE. **Es genérica**: los UUID, los filtros de escaneo, los tiempos y
el formato binario de cada orden y respuesta salen de un `.json`
([`config/device.json`](config/device.json)). Para usarla con otro sensor solo
hace falta cambiar ese `.json`, sin tocar el código, y se puede cargar otro
desde el propio móvil sin recompilar.

## Qué hace

- **Escaneo**: lista los dispositivos que cumplen el filtro (`scan`: prefijo
  del nombre, UUID de servicio anunciado o ID de fabricante; con que se cumpla
  uno basta), ordenados por RSSI. Tiene un interruptor "Mostrar todos" para
  ver también los que no lo cumplen. Respeta el límite de Android (más de 5
  escaneos en 30 s deja la app sin resultados, sin avisar): si hace falta,
  espera y lo dice.
- **Conexión**: pide la MTU (Android), comprueba que estén el servicio y las
  características, se suscribe a las notificaciones y hace una primera orden
  (`info`, o `list` de la raíz), que se reintenta por si llega antes de que la
  suscripción esté activa.
- **Explorador**: navega por carpetas, muestra tamaño y espacio de la flash, y
  permite **descargar**, **borrar** (con confirmación y aviso si no está
  descargado), **renombrar**, **crear carpetas** y **subir** archivos del
  móvil. Cada botón aparece solo si la operación está en el `.json`.
- **Descarga robusta**: progreso, velocidad y tiempo restante; comprobación del
  tamaño y del **CRC32**; si se corta la conexión, **reconecta y sigue** desde
  el último byte (si el sensor admite `offset`); si el CRC o el tamaño no
  cuadran, repite desde 0. La pantalla no se apaga mientras transfiere.
- **Descargas en el móvil**: lo descargado (en
  `documentos/descargas/<dispositivo>/<ruta>`), para compartir (correo,
  Drive…) o borrar, sin conectar el sensor.
- **Registro**: en la pantalla del sensor, botón "Registro" con los mensajes
  enviados y recibidos en hexadecimal y cómo se han interpretado. Útil para
  desarrollar el firmware.
- **Configuración**: muestra la configuración activa y permite cargar otro
  `.json` desde el móvil (se valida antes de usarlo y se explica cada error)
  o volver a la de fábrica.

## Estructura

```
config/device.json         configuración de fábrica (protocolo BLE-FS v1)
config/device.schema.json  esquema para el autocompletado del editor
src/core/                  sin React Native: lo usan la app, los tests y scripts/
  config.ts                tipos y validador del .json
  codec.ts                 codifica/decodifica mensajes según la lista de campos
  fsClient.ts              operaciones (list, read, write, delete...), cola, timeouts
  bytes.ts                 base64, UTF-8, CRC32
  scanFilter.ts, paths.ts, scanThrottle.ts, transferRate.ts
  testing/fakeSensor.ts    sensor simulado (referencia para el firmware)
  core.test.ts             tests
src/ble/                   react-native-ble-plx: escaneo y enlace (Transport)
src/hooks/                 useScanner, useDevice (reconexión, reanudación)
src/storage/               configuración cargada y archivos descargados
src/screens/, src/ui/      pantallas
scripts/checkConfig.ts     valida un .json desde la terminal
```

`FsClient` no sabe nada de BLE: escribe por un `Transport` y recibe lo que
llega por las notificaciones. Por eso los tests prueban todo el protocolo
contra un sensor simulado, sin dispositivo.

## Comandos

```bash
npm install
npm test                               # tests (runner de Node)
npm run check-config                   # valida config/device.json
npm run check-config -- otro.json      # valida otro .json
npm run typecheck
npm run lint
```

## Compilar e instalar

El BLE necesita código nativo: **no funciona con Expo Go**, hace falta un
*development build* o una build normal.

```bash
npx eas-cli@latest login
npx eas-cli@latest init                # la primera vez: crea el proyecto en EAS
npx eas-cli@latest build --profile development --platform android
npx expo start                         # y abre la app instalada
```

`--profile preview` da una build que no necesita el servidor de desarrollo.
En local, con Android Studio y el móvil por USB: `npm run android`.

---

## El `.json` de configuración

Todos los números aceptan decimal o texto hexadecimal (`"0x1F"`). Los UUID
pueden ser de 128 bits o cortos (`"180D"`). Lo que no se pone toma el valor
por defecto.

### `scan`

| Clave | Por defecto | Qué es |
|---|---|---|
| `namePrefixes` | `[]` | Pasa si el nombre empieza por alguno |
| `serviceUuids` | `[]` | Pasa si anuncia alguno de estos servicios |
| `manufacturerIds` | `[]` | Pasa si sus datos de fabricante empiezan por este ID (LE) |
| `minRssi` | `-100` | Más débil que esto, no se muestra |
| `durationMs` | `20000` | El escaneo para solo (0 = hasta pulsar Parar) |
| `forgetAfterMs` | `10000` | Se quita de la lista si deja de anunciarse |
| `allowShowAll` | `true` | Muestra el interruptor "Mostrar todos" |

Sin ningún filtro se muestran todos.

### `connection`

`mtu` (247; solo Android, iOS la negocia solo), `connectTimeoutMs`,
`commandTimeoutMs` (sin mensajes del sensor durante este tiempo = error; se
reinicia con cada mensaje o trozo de datos), `handshakeRetries` y
`handshakeTimeoutMs` (primera orden), `reconnectWindowMs` y
`reconnectRetryMs` (reconexión durante una descarga).

### `gatt`

- `service`: el servicio.
- `control`: donde la app escribe las órdenes. `write`: `"withResponse"`
  (por defecto; da control de flujo) o `"withoutResponse"` (más rápido).
- `response`: notificaciones con las respuestas.
- `data` (opcional): notificaciones con los bytes del archivo, crudos. Si no
  está, los datos tienen que venir en mensajes `read.chunk` por `response`.

### `byteOrder`, `fs` y `errors`

- `byteOrder`: `"little"` (por defecto) o `"big"`, para todos los enteros.
- `fs.root` y `fs.separator` (`"/"`), `fs.maxPathLength`,
  `fs.entryTypes` (valor del campo `type` de cada entrada: `file` 1, `dir` 2),
  `fs.integrity` (`"crc32"` o `"none"`), `fs.readSupportsOffset` (la descarga
  puede seguir desde un byte; si es `false`, tras un corte empieza de 0).
- `errors`: texto para cada código de error (`"-2": "No existe"`).

### Mensajes

Cada mensaje es una **lista de campos** en orden:

```json
{ "type": "u8", "value": "0x02" }                     // constante
{ "name": "offset", "type": "u32" }                    // entero
{ "name": "path", "type": "string", "length": "u8" }   // texto con prefijo de longitud
{ "name": "data", "type": "bytes", "length": "rest" }  // hasta el final
```

- `type`: `u8`, `u16`, `u32`, `i8`, `i16`, `i32`, `string` (UTF-8), `bytes`.
- `length` (solo `string`/`bytes`): `"u8"` o `"u16"` (prefijo con la
  longitud), `"zero"` (terminado en 0), `"rest"` (hasta el final; solo en el
  último campo) o un número de bytes fijo (se rellena con ceros).
- `value`: constante. Al enviar se escribe tal cual; al recibir **tiene que
  coincidir**, y así se reconoce cada respuesta. Toda respuesta necesita al
  menos una constante (normalmente el byte 0).
- La primera constante de una orden es su **código**: si una respuesta
  `result` o `error` tiene el campo `command`, solo se acepta si coincide.

**Nombres de campo con significado** (los demás se muestran tal cual en los
detalles del archivo):

| Dónde | Campos |
|---|---|
| Órdenes | `path`, `offset`, `from`, `to`, `size`, `crc32`, `data` |
| `info.reply` | `totalBytes`, `usedBytes` (el resto se guarda) |
| `list.item` | `name` (obligatorio; si trae ruta, se queda el final), `type`, `size` |
| `read.start` | `size` (obligatorio), `offset` (se comprueba) |
| `read.end` | `size`, `crc32` (opcionales; se comprueban si están) |
| `read.chunk` | `data` (obligatorio), `offset` (se comprueba) |
| `messages.result` | `status` (0 = bien; otro valor = código de error), `command` |
| `messages.error` | `code`, `command` |

### `operations`

Solo `list` es obligatoria; las demás activan su botón si están.

| Operación | Mensajes | Flujo |
|---|---|---|
| `info` | `request`, `reply` | orden → `reply` |
| `list` | `request`, `item`, `end` | orden → `item`… → `end` |
| `read` | `request`, `start`, `end`, `chunk`? | orden → `start` → datos → `end` |
| `cancel` | `request` | se envía sin esperar respuesta |
| `delete`, `mkdir`, `rename` | `request`, `reply`? | orden → `reply` o `messages.result` |
| `write` | `start`, `chunk`, `end`, `ackEveryChunks` | `start` → `result`; trozos; `end` → `result` |

En `write`, cada trozo lleva lo que cabe en `MTU - 3` menos su cabecera. Con
`ackEveryChunks: 0` el control de flujo es la escritura con respuesta; con
`N` el sensor tiene que mandar un `result` cada N trozos (y tras el último).
Si `end` tiene el campo `crc32`, se manda el CRC32 del archivo entero.

En cualquier momento el sensor puede mandar `messages.error` en vez de la
respuesta esperada, y `events.changed` para avisar de que algo ha cambiado
(la app vuelve a leer la carpeta).

---

## Protocolo de fábrica: BLE-FS v1

Es el que describe [`config/device.json`](config/device.json) y el que
implementa el sensor simulado
([`src/core/testing/fakeSensor.ts`](src/core/testing/fakeSensor.ts)), por si
quieres usarlo tal cual en el firmware. Enteros en little-endian; `str8` =
1 byte de longitud + UTF-8.

| UUID | Uso |
|---|---|
| `f5000001-0b1e-4f5a-9c3d-1a2b3c4d5e6f` | Servicio (y en el anuncio) |
| `f5000002-…` | Control (write) |
| `f5000003-…` | Respuestas (notify) |
| `f5000004-…` | Datos del archivo (notify) |

Nombre en el anuncio: `BleFs-…`.

| Orden | Bytes | Respuesta |
|---|---|---|
| INFO | `01` | `81` ver:u8 total:u32 usado:u32 etiqueta:str8 |
| LIST | `02` ruta:str8 | `82` tipo:u8 (1 archivo, 2 carpeta) tamaño:u32 nombre:str8 … y `83` n:u16 |
| READ | `03` offset:u32 ruta:str8 | `84` tamaño:u32 offset:u32, datos por `…0004`, `85` tamaño:u32 crc32:u32 |
| CANCEL | `04` | (deja de mandar) |
| DELETE | `05` ruta:str8 | `8E` `05` estado:i16 |
| MKDIR | `06` ruta:str8 | `8E` `06` estado:i16 |
| RENAME | `07` de:str8 a:str8 | `8E` `07` estado:i16 |
| WRITE_START | `08` tamaño:u32 ruta:str8 | `8E` `08` estado:i16 |
| WRITE_DATA | `09` offset:u32 datos… | (ninguna) |
| WRITE_END | `0A` crc32:u32 | `8E` `0A` estado:i16 |
| Error | | `8F` orden:u8 código:i16 |
| Aviso de cambio | | `86` contador:u32 |

Códigos de error: errno negativos de Zephyr/LittleFS (`-2` no existe, `-17`
ya existe, `-28` sin espacio, `-39` carpeta no vacía…). El CRC32 es el de
zlib (IEEE) del archivo entero desde el byte 0, también al reanudar.

## Notas

- **Una conexión a la vez**: la mayoría de sensores solo aceptan una.
- **Sin emparejamiento ni cifrado**: cualquiera que se conecte puede borrar.
  Si el firmware lo necesita, se añade en `src/ble/bleLink.ts`.
- **Seguir con la pantalla apagada**: la app la mantiene encendida mientras
  transfiere. Para descargas largas en segundo plano haría falta un servicio
  en primer plano en Android (como el de KayakSensorApp).
