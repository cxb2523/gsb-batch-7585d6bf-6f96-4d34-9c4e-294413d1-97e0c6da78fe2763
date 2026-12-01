# DESIGN.md — Sistema de Diseño (Visor de Topología Isométrica)

## 1. Dirección Visual: Instrumentación Técnica (Precision CAD)

La interfaz debe sentirse como una herramienta de ingeniería seria, no como un decorado de ciencia ficción ni una landing page SaaS. El diseño sigue el principio de **monocromo estructural + color estrictamente semántico**: el entorno es neutro y mate para que la vista detecte anomalías de red en menos de un segundo.

### Reglas Anti-Slop (PROHIBIDO)

Cualquier agente o desarrollador que trabaje en este proyecto debe evitar estrictamente:

- **Cero gradientes decorativos:** Nada de `bg-gradient-to-r`, fondos morado-cian, ni botones con degradados.
- **Cero azul marino genérico de Tailwind:** Prohibido usar `slate-900` (`#0f172a`) o `slate-950` (`#020617`) como base. Usar grises neutros puros (grafito/carbón).
- **Cero Bloom / Neon Glow:** No usar `UnrealBloomPass`, `box-shadow` de neón ni halos brillantes alrededor de nodos o tarjetas.
- **Cero Glassmorphism abusivo:** Nada de paneles flotantes con `backdrop-blur-xl`, opacidad lechosa y bordes gruesos brillantes. Los paneles son superficies sólidas o casi opacas (`94%`) con bordes de 1px.
- **Cero esquinas excesivamente redondeadas:** Máximo `4px` (`rounded-sm` o `rounded`). Prohibido `rounded-xl`, `rounded-2xl` o píldoras innecesarias en contenedores.
- **Cero emojis ni iconos decorativos** en el HUD. Si un elemento requiere indicador, usar geometría pura (punto de 6px, guion, flecha ASCII o icono técnico de 14px con trazo de `1.5px`).

---

## 2. Paleta de Color

### Superficies y Estructura (Neutros puros, sin tinte azulado)

| Token              | Hex       | Uso                                                |
| :----------------- | :-------- | :------------------------------------------------- |
| `--bg-canvas`      | `#0C0D0E` | Fondo de la escena Three.js                        |
| `--bg-panel`       | `#121315` | Paneles del HUD (controles e inspector)            |
| `--bg-elevated`    | `#1A1C1F` | Inputs, hover en filas, bloques de código/métricas |
| `--border-subtle`  | `#24272B` | Separadores internos y rejilla secundaria          |
| `--border-strong`  | `#353940` | Bordes de paneles, foco y controles activos        |
| `--text-primary`   | `#ECEEEF` | Nombres de nodos, valores principales              |
| `--text-secondary` | `#8F96A0` | Etiquetas, nombres de adaptadores, metadatos       |
| `--text-muted`     | `#565C66` | Unidades, ejes, elementos desactivados             |

### Color de Marca y Semántico (Esquema isoPulse — OPT-C)

El entorno mantiene superficies neutras y el color principal **Soft-Neon Cyan** (`#38BDF8` en oscuro / `#0284C7` en claro) actúa como hilo conductor entre la identidad (logo de capas isométricas), los bordes de nodos/zonas, la selección y el flujo nominal, combinado con **Emerald Pulse** (`#34D399`):

- **Marca / Selección / Foco / Flujo nominal:** `#38BDF8` (oscuro) / `#0284C7` (claro).
- **Healthy / Pulso activo:** `#34D399` (oscuro) / `#10B981` (claro).
- **Degraded / Latencia alta:** `#E5A00D` (oscuro) / `#F59E0B` (claro).
- **Down / Errores 5xx / WAF Block:** `#E5484D` (oscuro) / `#EF4444` (claro).
- **Alerta / Modo Drag activo:** `#FF5500` (naranja señal).

### Modo Claro (`[data-theme="light"]`, sistema por defecto)

- **Superficies:** `--bg-canvas: #F7F8FA`, `--bg-panel: #FFFFFF`, `--bg-elevated: #EDF1F6`, `--border-subtle: #CBD5E1`, `--border-strong: #94A3B8`.
- **Texto:** `--text-primary: #0F1419`, `--text-secondary: #3E4754`, `--text-muted: #697382`.
- **Escena 3D en claro:** cuerpos de nodos en neutro claro (`#EEF2F6` / `#E2E8F0`) con **color únicamente en las aristas (`LineSegments2`, `1.85px`)** en tonos neón suaves por tipo de servicio o color personalizado, y bordes de zona en `Line2` (`2.6px`, `#38BDF8` por defecto).

---

## 3. Tipografía y Datos

- **UI General:** `IBM Plex Sans`, `Inter` o `Geist` (pesos `400` y `500`, evitar `font-bold` pesado).
- **Datos, métricas, IDs e IPs:** `IBM Plex Mono` o `JetBrains Mono`.
- **Regla obligatoria:** Toda cifra dinámica (`rps`, `ms`, `%`, `timestamp`) debe llevar `font-variant-numeric: tabular-nums` para evitar saltos horizontales al actualizarse.

### Jerarquía del HUD

- **Micro-cabeceras de sección:** `10px`–`11px`, `uppercase`, `letter-spacing: 0.08em`, color `--text-secondary`, fuente mono.
- **Valores métricos principales:** `18px`–`20px`, fuente mono, peso `500`, color `--text-primary`.
- **Cuerpo / etiquetas de fila:** `12px`–`13px`, interlineado compacto (`1.4`).

---

## 4. Estética de la Escena 3D (Three.js)

El plano debe recordar a una maqueta arquitectónica o a un diagrama técnico en CAD de alta precisión, nunca a un videojuego cyberpunk.

### Iluminación y Materiales

- **Acabado mate:** Usar `MeshStandardMaterial` con `roughness: 0.85` y `metalness: 0.08`, o `MeshLambertMaterial`. Evitar superficies metálicas brillantes o reflectantes.
- **Luz de estudio neutra:** Combinación de `HemisphereLight` suave + `DirectionalLight` principal en ángulo alto (para proyectar caras con tres tonos claros de gris que definan el volumen isométrico sin necesidad de texturas complejas).
- **Aristas marcadas (Clave visual):** Añadir `EdgesGeometry` + `LineSegments` (color `#3A3F47`, opacidad `0.7`) a las geometrías de los nodos. Esto aporta nitidez instantánea de plano técnico a cualquier nivel de zoom.

### Rejilla y Grupos (Zonas)

- **Plano base:** Rejilla muy sutil (`#181A1D`) o matriz de cruces (`+`) discretas en las intersecciones principales.
- **Plataformas de grupo (`Edge`, `DMZ`, `Core`):** Placas finas (`height: 0.08`) en `#15171A` con borde perimetral continuo de 1px (`#2C3036`). Etiqueta del grupo alineada a una esquina exterior en fuente mono `uppercase` de bajo contraste.

### Nodos (Geometría Procedural)

Formas bajas, sólidas y diferenciables por silueta (no por color de cuerpo):

- **CDN / WAF:** Prisma hexagonal bajo o bloque con ranuras frontales.
- **Load Balancer:** Bloque rectangular ancho con dos módulos superiores simétricos.
- **App Server:** Torre sobria (proporción 1:1.6:1) con pequeñas muescas horizontales.
- **Database:** 3 discos cilíndricos apilados con ligera separación entre sí.
- **Cache (Redis):** Cubo compacto elevado ligeramente sobre su base.
- **Indicador de estado:** Un único LED físico (cilindro diminuto o barra fina de `0.06` en el borde superior del nodo) que cambia al color semántico. El cuerpo del nodo permanece siempre en gris técnico (`#22252A` / `#2A2E35`).

### Enlaces y Partículas de Tráfico

- **Trazado:** Líneas ortogonales estrictas (ángulos de 90° sobre ejes X/Z, con pequeños chaflanes de 45° opcionales en las esquinas). Grosor fino y constante (`1.5px`–`2px` con `Line2`), color base `#2E3238`.
- **Partículas (`InstancedMesh`):** En lugar de esferas brillantes, usar **segmentos/cápsulas cortas** alineadas con la dirección del enlace (como pulsos en un osciloscopio).
  - Tráfico sano: pulsos en blanco apagado (`#C8CDD4`) o verde técnico.
  - Tráfico con errores: solo la proporción correspondiente de pulsos cambia a ámbar o rojo; el enlace solo se tiñe de rojo si `errorRate` supera el umbral crítico.

---

## 5. Componentes del HUD (Vue 3 + Tailwind)

El HUD debe ocupar el mínimo espacio posible y dejar al menos el **80% del viewport libre** para el plano isométrico.

- **Layout:** Paneles anclados a `16px` de los bordes (`top-4 left-4`, `top-4 right-4`), ancho fijo (`260px` para fuentes de datos, `300px` para el inspector).
- **Superficies:** `bg-[#121315]/95 border border-[#24272B] rounded-sm`. Sin `shadow-2xl`.
- **Switches de adaptadores:** Interruptores rectangulares minimalistas (estilo hardware) con punto de estado (`6px`) al lado del nombre de la fuente.
- **Botón "Simular incidencia":** Botón secundario con borde `#353940` que, al activarse, pasa a estado de alerta controlada (`border-[#E5484D] text-[#E5484D] bg-[#E5484D]/10`) con texto claro (`INCIDENCIA ACTIVA`).
- **Etiquetas 3D (`CSS2DRenderer`):** Fondo `#0C0D0E/85`, borde `1px solid #24272B`, padding `2px 6px`, texto `11px` mono. `pointer-events: none` para no bloquear el arrastre del mapa. Al hacer hover o seleccionar un nodo, su etiqueta pasa a borde `#EDEDEC`.

---

## 6. Movimiento e Interacción

- **Sensación mecánica, no elástica:** Transiciones CSS rápidas y secas (`120ms ease-out`). Prohibido usar curvas con rebote (_spring/bounce_).
- **Feedback de selección:** Al hacer clic en un nodo, un marco cuadrado fino en el suelo (retícula de 4 esquinas) rodea la base del nodo seleccionado.
- **Cámara (`MapControls`):** Damping suave (`dampingFactor = 0.08`) para que el paneo tenga peso físico sin sentirse lento.
