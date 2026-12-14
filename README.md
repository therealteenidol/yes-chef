# 👨‍🍳 YES CHEF

**Yes Chef** es una app web (PWA, se instala en el móvil) para organizar el **menú semanal con IA** y la **lista de la compra compartida** de toda la familia.

- **Familias**: cada persona tiene su cuenta; una crea la familia y comparte un enlace o código de invitación. Todos ven y editan lo mismo, y los cambios aparecen al instante en los demás móviles.
- **Gustos**: cada miembro apunta lo que le gusta, lo que no y sus alergias (también se pueden apuntar las de otro miembro, p. ej. los niños).
- **Menú con IA (Claude, Gemini o ChatGPT, la que elija la familia)**: genera la semana teniendo en cuenta los gustos de todos y los *tips* de la familia («pescado 2 veces», «cenas ligeras»…). Cada plato se puede editar a mano o cambiar por otra idea de la IA.
- **Lista de la compra**: se crea desde el menú, sumando ingredientes repetidos y agrupada por secciones del súper. Todos pueden añadir, marcar y borrar.
- **Supermercados**: en *Familia → Supermercados* el administrador guarda la web de cada súper (Dia, Mercadona…), el usuario y la contraseña, y marca cuál es el principal. Los usará el agente de compra.

Al añadir un supermercado se elige de una lista ya preparada (Dia, Mercadona, Carrefour, Alcampo, Eroski, Consum, El Corte Inglés, Ahorramas) o se pone una web propia. El asistente que llena el carrito funciona en **Dia, Mercadona y Carrefour** (ver abajo); para el resto se abre su web y la compra se hace a mano.

## Cómo está hecha

| Parte | Dónde vive | Coste |
|---|---|---|
| La app (HTML + CSS + JavaScript, sin compilar nada) | GitHub Pages, en `https://yeschef.teenidol.es` | Gratis |
| Cuentas, base de datos y tiempo real | [Supabase](https://supabase.com) | Gratis (plan Free) |
| Llamadas a la IA | Una *Edge Function* de Supabase (`supabase/functions/ai`) | Gratis en Supabase; la IA (Claude, Gemini o ChatGPT) se paga aparte con tu API key (unos céntimos por menú) |
| App Android con la compra en Dia | `android-app/` (Capacitor), compilada por GitHub Actions | Gratis |

Las **API keys de IA** y las **contraseñas de los supermercados** se guardan cifradas (AES-GCM) en tablas que el navegador no puede leer. Solo el servidor (la Edge Function y, más adelante, el agente de compra) las puede descifrar, así que una vez guardadas nunca vuelven al móvil de nadie, ni siquiera al del administrador. Cada familia solo puede ver sus propios datos gracias a las reglas de seguridad (RLS) de la base de datos.

```
index.html, styles.css, js/          la app
config.js                            URL y clave pública de Supabase (lo rellenas tú)
manifest.webmanifest, sw.js, icons/  lo que la hace instalable (PWA)
supabase/migrations/0001_init.sql    tablas, seguridad y funciones de la base de datos
supabase/migrations/0002_grants.sql  permisos de las tablas
supabase/migrations/0003_supermarkets.sql  supermercados y sus contraseñas cifradas
supabase/migrations/0004_menu_variants.sql platos distintos por miembro
supabase/migrations/0005_buy_rules.sql     regla de compra de cada producto (marca blanca, parecido, saltar)
supabase/migrations/0006_ai_trial.sql      límites de la IA de prueba
supabase/migrations/0007_members_without_account.sql  miembros sin cuenta (hijos) y código para darles su cuenta
supabase/migrations/0008_double_portion.sql          ración doble para quien come más de lo normal
supabase/migrations/0010_purchase_history.sql        historial de la compra y lo que queda en casa
supabase/migrations/0009_recipes.sql                 receta de cada plato del menú
supabase/migrations/0011_ai_providers.sql            varias IA por familia (Claude, Gemini, ChatGPT)
js/dia.js, js/dia-run.js             asistente de compra (elige productos y llena el carrito)
js/markets.js, js/adapters.js        supermercados preparados y lo propio de cada uno (Dia, Mercadona, Carrefour)
dia.html, js/dia-popup.js, js/dia-bookmarklet.js  botón de la barra de marcadores (ordenador)
android-app/                         la app Android (carga la web y abre dia.es por dentro)
tests/                               pruebas: node --test tests/*.test.mjs
supabase/functions/ai/index.ts       función que habla con la IA (Claude, Gemini o ChatGPT)
```

## Puesta en marcha (unos 15 minutos)

### 1. Crear el proyecto de Supabase

1. Entra en [supabase.com](https://supabase.com), crea una cuenta y pulsa **New project**. Elige una región de Europa (p. ej. *West EU (Ireland)*) y una contraseña para la base de datos (guárdala).
2. Cuando termine de crearse, ve a **SQL Editor → New query**, pega todo el contenido de [`supabase/migrations/0001_init.sql`](supabase/migrations/0001_init.sql) y pulsa **Run**. Debe terminar con *Success*.
3. Haz lo mismo con [`supabase/migrations/0002_grants.sql`](supabase/migrations/0002_grants.sql) (da a la app permiso para usar las tablas; sin él sale *permission denied for table profiles*).
4. Y con [`supabase/migrations/0003_supermarkets.sql`](supabase/migrations/0003_supermarkets.sql) (crea los supermercados de la familia).
5. Y con [`supabase/migrations/0004_menu_variants.sql`](supabase/migrations/0004_menu_variants.sql) (permite platos distintos para cada miembro).
6. Y con el resto de archivos de `supabase/migrations/`, en orden (0005, 0006, 0007, 0008…). El 0007 permite añadir miembros sin cuenta, como los hijos, y el 0008 marcar a quien come el doble. El 0009 guarda la receta de cada plato y el 0011 permite elegir entre varias IA.

### 2. Configurar el inicio de sesión

En **Authentication → URL Configuration**:

- **Site URL**: `https://yeschef.teenidol.es/`
- **Redirect URLs**: añade `https://yeschef.teenidol.es/**` y, si vas a probar en tu PC con WAMP, también `http://localhost/menus-app/`.

Opcional: en **Authentication → Sign In / Providers → Email** puedes desactivar *Confirm email* para que las cuentas funcionen sin tener que confirmar el correo. Si lo dejas activado, Supabase envía el email de confirmación (el plan gratis tiene un límite bajo de emails por hora).

### 3. Crear la función de IA

1. Genera una clave de cifrado. Lo más fácil: abre la consola del navegador (F12 → Consola), pega esto y copia el resultado (64 letras y números):
   ```js
   [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, "0")).join("")
   ```
2. En Supabase, ve a **Edge Functions → Secrets** y añade un secreto llamado `APP_ENCRYPTION_KEY` con ese valor. Guárdalo también en un sitio seguro: si lo pierdes o lo cambias, solo habrá que volver a escribir las API keys de IA en la app.
3. Ve a **Edge Functions → Deploy a new function → Via Editor**, llámala exactamente `ai`, borra el código de ejemplo, pega el de [`supabase/functions/ai/index.ts`](supabase/functions/ai/index.ts) y pulsa **Deploy**.

   (Alternativa con terminal: `npx supabase login`, `npx supabase link --project-ref TU_REF` y `npx supabase functions deploy ai`.)

### 4. Conectar la app con Supabase

En **Project Settings → API** (o **API Keys**) copia la **Project URL** y la clave pública (**anon public** o **publishable key**) y pégalas en [`config.js`](config.js):

```js
window.MENUS_CONFIG = {
  supabaseUrl: "https://abcdefghijkl.supabase.co",
  supabaseAnonKey: "eyJhbGciOi...",
};
```

Esta clave está pensada para ir en el navegador, no pasa nada por subirla a GitHub. **Nunca** pongas ahí la `service_role` / *secret key* ni ninguna API key de IA.

### 5. Publicarla en GitHub Pages

1. En el repositorio: **Settings → Pages → Build and deployment → Deploy from a branch**, rama `main`, carpeta `/ (root)`.
2. En **Custom domain** pon `yeschef.teenidol.es` (el archivo `CNAME` del repo ya lo indica).
3. En el panel de DNS de `teenidol.es` (donde tengas registrado el dominio) crea este registro:

   | Tipo | Nombre / Host | Valor / Destino |
   |---|---|---|
   | `CNAME` | `yeschef` | `therealteenidol.github.io` |

   Mientras ese registro no exista, GitHub muestra *«yeschef.teenidol.es is improperly configured… InvalidDNSError»*. Los cambios de DNS tardan de unos minutos a unas horas en propagarse; cuando GitHub lo detecte, marca **Enforce HTTPS**.
4. La app quedará en `https://yeschef.teenidol.es`.

### 6. Primer uso

1. Abre la web, crea tu cuenta y pulsa **Crear familia**.
2. En **Familia → Inteligencia artificial**, pega la API key de la IA que quieras usar: Claude ([console.anthropic.com](https://console.anthropic.com) → *API Keys*), Gemini ([aistudio.google.com](https://aistudio.google.com/apikey) → *Get API key*) o ChatGPT ([platform.openai.com](https://platform.openai.com/api-keys) → *API keys*). Claude y ChatGPT necesitan saldo en la cuenta; Gemini tiene un nivel gratis con límites.
3. Comparte el enlace de invitación con tu familia.
4. Cada uno rellena sus **Gustos**, y en **Menú** pulsa **Generar semana con IA**.

Para instalarla en el móvil: en Android (Chrome) menú ⋮ → *Añadir a pantalla de inicio*; en iPhone (Safari) botón compartir → *Añadir a pantalla de inicio*.

## Actualizar una instalación que ya funciona (supermercados)

Si ya tenías la app funcionando antes de que existiera la sección **Supermercados**, solo hay que hacer dos cosas en Supabase:

1. **SQL Editor → New query**: pega [`supabase/migrations/0003_supermarkets.sql`](supabase/migrations/0003_supermarkets.sql) y pulsa **Run** (debe salir *Success*).
2. **Edge Functions → ai → Code**: sustituye el código por el nuevo [`supabase/functions/ai/index.ts`](supabase/functions/ai/index.ts) y pulsa **Deploy**. El secreto `APP_ENCRYPTION_KEY` no se toca: se usa la misma clave para cifrar las contraseñas.

Si te saltas el paso 2, al guardar un supermercado la app avisa de que la función está desactualizada.

## Actualizar una instalación que ya funciona (platos distintos por miembro)

Cada comida del menú puede tener un plato común y, además, platos distintos para quien no quiera o no pueda comer el común. La IA pone un solo plato cuando los gustos encajan y una variante para alguien cuando chocan (alergias, cosas que no le gustan, vegetariano…), y reparte los favoritos de cada uno durante la semana. Al tocar una comida puedes añadir a mano un **Plato distinto para alguien**. La lista de la compra suma los ingredientes de todos los platos, cada uno con sus raciones.

1. **SQL Editor → New query**: pega [`supabase/migrations/0004_menu_variants.sql`](supabase/migrations/0004_menu_variants.sql) y pulsa **Run**.
2. **Edge Functions → ai → Code**: sustituye el código por el nuevo [`supabase/functions/ai/index.ts`](supabase/functions/ai/index.ts) y pulsa **Deploy**.

Al generar la semana hay una casilla para desactivar los platos distintos si una semana preferís un único menú para todos.

## IA de prueba (clave por defecto)

Si una familia no ha puesto su API key de Claude, la app puede usar una clave tuya para que pruebe la IA sin configurar nada. La clave vive solo como secreto de la función en Supabase: nunca va a GitHub ni al navegador. Cada familia tiene un límite de usos al mes (cada «Generar semana», cada tanda de ingredientes y cada «Cambiar este plato» cuenta uno), y hay otro límite total entre todas las familias. Si Claude falla, el uso no se descuenta. En cuanto la familia pone su propia key, se usa la suya y deja de contar.

1. **SQL Editor → New query**: pega [`supabase/migrations/0006_ai_trial.sql`](supabase/migrations/0006_ai_trial.sql) y pulsa **Run**.
2. Crea una API key en [console.anthropic.com](https://console.anthropic.com) → *API Keys* (mejor una solo para esto, llamada p. ej. «yeschef-prueba»). En **Settings → Limits** pon un límite de gasto mensual: es la red de seguridad final.
3. En Supabase, **Edge Functions → Secrets**, añade:

   | Secreto | Valor | ¿Obligatorio? |
   |---|---|---|
   | `ANTHROPIC_API_KEY_DEFAULT` | tu API key (`sk-ant-…`) | Sí |
   | `AI_TRIAL_FAMILY_LIMIT` | usos al mes por familia (por defecto `60`) | No |
   | `AI_TRIAL_GLOBAL_LIMIT` | usos al mes entre todas las familias (por defecto `1000`, `0` = sin límite) | No |
   | `AI_TRIAL_UNTIL` | último día de la prueba, `AAAA-MM-DD` (vacío = sin fin) | No |
   | `AI_TRIAL_MODEL` | `claude-sonnet-5-5` o `claude-haiku-5-5` para que la prueba salga más barata (vacío = el modelo que elija la familia) | No |

4. **Edge Functions → ai → Code**: sustituye el código por el nuevo [`supabase/functions/ai/index.ts`](supabase/functions/ai/index.ts) y pulsa **Deploy**.

Para cortar la prueba basta con borrar el secreto `ANTHROPIC_API_KEY_DEFAULT` (o poner `AI_TRIAL_FAMILY_LIMIT` a `0`). Lo gastado por cada familia se ve en **Table Editor → ai_trial_usage**.

## Lista de la compra sin productos repetidos

La IA pone a cada ingrediente el nombre con el que se compra y reutiliza los nombres que ya salen en otros platos de la semana. Al pasar el menú a la lista, la app junta el mismo producto escrito de formas distintas (plurales, tildes, orden de palabras, "troceado", "rallado"…) y suma las cantidades. Si hay IA disponible, hace además un repaso final (`merge_list`, cuenta como un uso de IA) para casos como "queso parmesano rallado" y "queso rallado".

Para activarlo en una instalación que ya funciona: **Edge Functions → ai → Code**, sustituye el código por el nuevo [`supabase/functions/ai/index.ts`](supabase/functions/ai/index.ts) y pulsa **Deploy**. Sin ese paso la junta automática de la app funciona igual, pero sin el repaso de la IA ni las nuevas instrucciones.

## Compra en el súper con la app Android

Lo que sigue vale igual para **Mercadona y Carrefour**: se usa el supermercado principal de la familia. En Carrefour el carrito se llena sin entrar en la cuenta y Carrefour la pide al abrir el carrito; en Mercadona hay que entrar antes.

La app Android es la misma web de siempre, pero instalada, y además puede abrir **dia.es por dentro**. En la lista de la compra aparece **Llenar carrito de Dia**: se abre dia.es, entras con tu cuenta de Dia la primera vez (se queda guardada en el móvil) y Yes Chef busca cada producto pendiente y lo mete en tu carrito. Lo añadido pasa a «En el carro» con el producto elegido. **El pago lo haces tú**: Yes Chef nunca toca esa parte. Tu contraseña de Dia no sale del móvil.

**Entrada con la contraseña guardada**: si en *Familia → Supermercados* hay usuario y contraseña del súper principal, la app entra sola en su web (rellena el formulario y pulsa «Entrar») y luego llena el carrito. Si sale un captcha o la contraseña falla (lo intenta 3 veces como mucho), entras tú. La contraseña la descifra la función `ai` (acción `market_login`, solo para miembros de la familia) y la app solo la escribe en páginas del propio súper. Hay que volver a desplegar la función `ai` y tener el APK nuevo.

Cada producto de la lista tiene una regla (se cambia en **Editar**):

- **Marca blanca (Dia) o parecido** (la de siempre): marca Dia si la hay; si no (fruta, verdura…), lo que mejor encaje.
- **Lo más parecido, cualquier marca.**
- **Solo si hay uno igual**: si Dia no tiene algo que encaje de verdad, no se compra.

Lo que no se ha podido añadir sale al final con hasta 4 alternativas de Dia (con foto y precio): eliges la que quieras y pulsas **Añadir alternativas**.

Evita productos transformados que no has pedido (tomate frito o troceado cuando pides tomates, arroz con leche cuando pides arroz) y calcula cuántas unidades hacen falta según la cantidad (2 l de leche son 2 bricks, no un pack de 6).

**Puesta en marcha:**

1. **SQL Editor → New query**: pega [`supabase/migrations/0005_buy_rules.sql`](supabase/migrations/0005_buy_rules.sql) y pulsa **Run**.
2. En GitHub, **Settings → Secrets and variables → Actions**, crea `ANDROID_KEYSTORE_BASE64` (la clave de firma en base64) y `ANDROID_KEYSTORE_PASSWORD`. Guarda una copia de la clave: sin ella no se puede actualizar la app ya instalada.
3. Cada cambio en `android-app/` que llega a `main` compila la app y la deja en la release **android**. Descárgala en el móvil desde [yeschef.apk](https://github.com/therealteenidol/menus-app/releases/download/android/yeschef.apk) (o desde la propia lista de la compra) y ábrela; Android pedirá permitir instalar apps de esa fuente.

Los cambios de la web (incluida la forma de elegir productos) llegan a la app sin reinstalar nada; solo hace falta una versión nueva del APK si cambia `android-app/`.

## Compra en Dia desde el ordenador (botón de marcadores)

En la lista de la compra, **Botón para el ordenador** explica cómo arrastrar el botón **Yes Chef → Dia** a la barra de marcadores (Chrome, Edge o Firefox). Luego, estando en www.dia.es con tu cuenta de Dia, pulsas el marcador: se abre una ventanita de Yes Chef con la lista pendiente y, al pulsar **Llenar carrito**, se meten los productos en tu carrito de Dia con las mismas reglas que en la app Android. Lo añadido pasa a «En el carro» y el pago lo haces tú.

Cómo funciona por dentro: el marcador abre `dia.html` (la ventanita, que lee la lista con tu sesión de Yes Chef) y carga `js/dia-bookmarklet.js` dentro de dia.es. Se hablan con `postMessage`, comprobando el origen de cada mensaje: la lista solo se envía a dia.es y solo se acepta lo que viene de yeschef.teenidol.es. No hace falta instalar ninguna extensión ni guardar la contraseña de Dia. Tienes que haber entrado en Yes Chef en ese mismo navegador.

## Probar en local con WAMP

Copia la carpeta a `C:\wamp64\www\menus-app`, rellena `config.js` y abre `http://localhost/menus-app/`. No hace falta PHP ni MySQL: WAMP solo sirve los archivos. (Cualquier servidor estático vale, p. ej. `python -m http.server`.)

## Modelos de IA

Cada familia elige qué IA usa y puede tener guardadas varias keys a la vez (por ejemplo una de Claude y otra de Gemini) para cambiar cuando quiera, en *Familia → Inteligencia artificial*:

| IA | Modelos en la lista (el primero es el recomendado) | Dónde se saca la key |
|---|---|---|
| **Claude** (Anthropic) | Opus 5.5, Sonnet 5.5, Haiku 5.5 | [console.anthropic.com](https://console.anthropic.com/settings/keys) |
| **Gemini** (Google) | 3.8 Flash, 4 Argon, 3.5 Flash-Lite | [aistudio.google.com](https://aistudio.google.com/apikey) |
| **ChatGPT** (OpenAI) | GPT-6.2 Sol, GPT-6.3 Astra, GPT-6 Luna | [platform.openai.com](https://platform.openai.com/api-keys) |

- En **IA que se usa** se elige el proveedor y en **Modelo** uno de la lista, o **Otro modelo** para escribir el nombre de uno que salga nuevo sin esperar a actualizar la app.
- Al guardar la primera key de una IA, si la que estaba elegida no tenía key, pasa a usarse la nueva. Si se borra la key de la IA en uso y hay otra guardada, se pasa a esa.
- La IA de prueba (clave por defecto, ver arriba) es de Claude: solo se usa si la familia tiene elegido Claude y no ha puesto su key.
- Las keys van cifradas en la tabla `family_ai_keys`, que el navegador no puede leer; la app solo ve una pista (`sk-ant-api…abcd`).

Para añadir otro proveedor hay que tocar `PROVIDERS` y una función `…Text` en `supabase/functions/ai/index.ts`, `AI_PROVIDERS` en `js/app.js` y la lista de proveedores de la migración.

La generación va en dos pasos para no superar el tiempo máximo de la función: primero los platos de la semana y después los ingredientes en tandas pequeñas.

**Para activarlo** hay que ejecutar [`supabase/migrations/0011_ai_providers.sql`](supabase/migrations/0011_ai_providers.sql) en **SQL Editor** (copia la key de Claude que ya tuvieseis, no hay que volver a escribirla) y volver a desplegar la función `ai`.

## Cosas a saber

- El plan gratis de Supabase **pausa el proyecto tras una semana sin uso**. Si pasa, se reactiva desde el panel de Supabase con un clic.
- Si cambias la base de datos en el futuro, las nuevas migraciones irán en `supabase/migrations/` numeradas (`0002_…`), y se ejecutan igual desde el SQL Editor.
- Si actualizas la app y el móvil sigue mostrando la versión vieja, cierra y vuelve a abrir la app (el service worker se actualiza solo).

## Compra anterior: lo que queda en casa

Cada producto que se marca como comprado en la lista (a mano o desde el asistente del súper) se apunta en un historial. Con él:

- **Al generar la semana** sale «¿Os queda algo de la semana pasada?» con lo fresco de la última compra (pollo, verdura, yogures…). Lo que marques, y lo que escribas en «Otras cosas que tengáis», se lo pasa a la IA para que lo use en los primeros días.
- **Al pasar el menú a la lista** sale «Antes de hacer la lista»: pregunta si os sigue quedando lo que dura más de una semana y ya comprasteis (huevos, aceite, arroz, especias…), y trae ya marcado lo que dijisteis que teníais al crear el menú. Lo marcado no se añade a la lista.

Necesita ejecutar [`supabase/migrations/0010_purchase_history.sql`](supabase/migrations/0010_purchase_history.sql) en **SQL Editor** y volver a desplegar la función `ai`. Lo ya marcado como comprado al ejecutarla cuenta como compra anterior.
## Recetas

Cada plato del menú trae su receta (pasos y tiempo aproximado). La IA la escribe a la vez que calcula los ingredientes, así la receta usa justo lo que va a la lista de la compra, para las raciones de ese plato (platos propios de un miembro incluidos). Se ve al tocar el plato en **Menú**. Los platos que ya tenían ingredientes de antes muestran **Escribir la receta con IA**, que la escribe con esos mismos ingredientes. Si cambias el nombre de un plato a mano, su receta se borra y se vuelve a escribir al calcular los ingredientes.

Necesita ejecutar [`supabase/migrations/0009_recipes.sql`](supabase/migrations/0009_recipes.sql) en **SQL Editor** y volver a desplegar la función `ai`.

## Miembros sin cuenta (hijos)

En **Familia → Miembros → Añadir miembro sin cuenta** se crea un miembro que no usa la app: tiene sus gustos (cualquiera de la familia los apunta), entra en el menú y la IA lo tiene en cuenta.

Si un día se hace una cuenta, toca **Darle su cuenta** junto a su nombre: sale un código (y un enlace) que caduca en 7 días. Al registrarse, lo pone en **Unirme a una familia**; si ya estaba dentro con su cuenta, en **Familia → Mi cuenta → Vincular**. Sus gustos y sus platos del menú pasan a su cuenta y el miembro sin cuenta desaparece.

Necesita ejecutar [`supabase/migrations/0007_members_without_account.sql`](supabase/migrations/0007_members_without_account.sql) en **SQL Editor**.
