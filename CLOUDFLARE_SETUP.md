# ESPARTA · Servidor privado de IA

La app web está publicada en GitHub Pages. Este Worker actúa como intermediario para que las claves de Gemini, Groq u OpenAI nunca estén dentro de `index.html`.

## 1. Crear el servidor
1. Entra a https://dash.cloudflare.com/ y crea una cuenta si aún no tienes.
2. Abre **Workers & Pages** → **Create** → **Create Worker**.
3. Ponle un nombre, por ejemplo `esparta-ai`, y crea el Worker.
4. Abre **Edit code**, reemplaza el contenido de ejemplo por el archivo `worker.js` de este repositorio y pulsa **Deploy**.
5. Copia la dirección que termina en `.workers.dev`.

## 2. Añadir secretos en Cloudflare
En el Worker abre **Settings** → **Variables and Secrets** → **Add** → **Secret**. Añade:
- `ESPARTA_ACCESS_TOKEN`: crea una contraseña larga y aleatoria, solo para ESPARTA. No la pongas en GitHub ni la compartas.
- `GROQ_API_KEY`: clave de Groq (opcional hasta que quieras usar Groq).
- `GEMINI_API_KEY`: clave de Gemini (necesaria para análisis de vídeo).
- `OPENAI_API_KEY`: clave de OpenAI (opcional).

Añade también estas variables de texto (no son secretos):
- `ALLOWED_ORIGIN` = `https://cuervo391.github.io`
- `DEFAULT_PROVIDER` = `groq`

Puedes configurar solo el proveedor que vayas a usar; no necesitas introducir las tres claves. Después de cambiar variables, vuelve a desplegar el Worker si Cloudflare te lo solicita.

## 3. Conectar la app
1. Abre ESPARTA → Perfil.
2. En **Conexión privada de IA**, pega la dirección `.workers.dev`.
3. Elige el proveedor que tenga su clave configurada en Cloudflare.
4. En **Clave privada de acceso**, escribe el mismo valor que guardaste como `ESPARTA_ACCESS_TOKEN`.
5. Pulsa **Probar conexión privada**.

## Modelos y límites
Los modelos se pueden cambiar desde las variables `GROQ_MODEL`, `GEMINI_MODEL` y `OPENAI_MODEL` en Cloudflare. La disponibilidad, límites y precios dependen del proveedor y pueden cambiar. Groq/OpenAI admiten chat y fotos con modelos compatibles; el análisis de vídeo de ESPARTA está reservado a Gemini.

## Privacidad y alcance
- Las claves de proveedor solo viven en los secretos del Worker.
- El token de acceso se guarda en el almacenamiento local de tu navegador, no en el repositorio.
- El Worker solo acepta el origen configurado y requiere el token privado. Esto reduce el uso ajeno, pero no equivale a una cuenta de usuario ni a una protección infalible: no publiques el token.
- No subas claves a GitHub ni las pegues en el chat.
- La versión actual tiene un límite de 18 MB para clips de vídeo y 8 MB para fotos.

## Nota
Hasta que crees y despliegues el Worker y añadas al menos un secreto de proveedor, las funciones locales de ESPARTA funcionan, pero las llamadas de IA mostrarán que falta configurar el servidor.
