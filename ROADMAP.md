# Roadmap de Necroprode

Actualizado: 23 de diciembre de 2026.

Este documento describe el estado del producto, el alcance propuesto y el orden recomendado. Los estados indican planificación; un punto no se considera terminado hasta cumplir sus criterios de aceptación.

## Estado actual

### Completado

- **Base de arquitectura:** relevamiento inicial completado y arquitectura actual documentada en [ARCHITECTURE.md](./ARCHITECTURE.md), incluyendo flujo de ejecución, API, modelo de datos y límites actuales.
- **Nombres estandarizados:** búsqueda de personas vivas en Wikidata, selección de una identidad canónica y conservación de su identificador.
- **Listas sin duplicados:** la interfaz y el servidor impiden agregar dos veces a una misma persona, incluso usando alias diferentes.
- **Autocompletado más fluido:** sugerencias en caché del lado del cliente por cinco minutos, con un máximo de cien personas, mientras se actualizan los resultados de Wikidata.
- **Perfil básico:** cada usuario puede editar su nombre visible sin cambiar su identificador de acceso; el email no se publica y Google propone el nombre de su cuenta como valor inicial.
- **Validación:** suite actual de 25 tests aprobada para los cambios de personas, autenticación, duplicados y perfil.

## Prioridades y fases

### 1. Mejorar la UI

**Estado:** en curso · primera iteración aplicada; resta validar los flujos autenticados en todos los tamaños.

**Objetivo:** hacer que las pantallas sean coherentes, claras y utilizables en móvil y escritorio sin cambiar las reglas del juego.

**Avance inicial:** se agregó una hoja de estilos compartida con tokens visuales, tarjetas, navegación, formularios y estados de foco. Login/registro tiene un selector claro entre ambos modos, confirmación de contraseña visible solo al crear cuenta y validación de coincidencia, además de ajustes responsive y etiquetas accesibles; queda revisar dashboard, administración y leaderboard en contexto.

**Alcance:**

- Definir colores, tipografía, espaciado, botones, formularios, tablas y estados reutilizables.
- Mejorar dashboard, inicio de sesión, leaderboard y panel de administración.
- Cubrir estados de carga, listas vacías, errores, confirmaciones y acciones deshabilitadas.
- Revisar navegación con teclado, foco visible, etiquetas y contraste.
- Reducir la dependencia de estilos duplicados y del Tailwind cargado desde CDN cuando el flujo de compilación esté definido.

**Criterios de aceptación:**

- Las pantallas principales mantienen una apariencia consistente en móvil y escritorio.
- Las tareas frecuentes se pueden completar con teclado y los errores indican cómo resolverlos.
- No se rompen los flujos de login, edición de listas, administración ni leaderboard.

### 2. Crear una base de escalabilidad y operación

**Estado:** pendiente · lista para empezar.

**Objetivo:** hacer que los cambios de esquema y los procesos de producción sean predecibles antes de sumar funciones que dependan de tareas automáticas.

**Alcance:**

- Definir migraciones versionadas y repetibles para la base de datos.
- Separar responsabilidades de rutas, servicios y acceso a datos donde reduzca acoplamiento.
- Agregar logs estructurados, manejo consistente de errores y endpoints de salud/readiness.
- Revisar límites, timeouts, reintentos y configuración del pool de MySQL.
- Definir cómo se ejecutarán trabajos programados en producción, con un único ejecutor, bloqueo ante ejecuciones simultáneas, reintentos y visibilidad de fallos.
- Documentar respaldos y recuperación de datos.

**Criterios de aceptación:**

- Una instalación existente puede actualizar el esquema sin perder datos.
- La aplicación informa si está viva y si puede atender solicitudes.
- Los procesos programados no se duplican al escalar o reiniciar la aplicación.
- Fallos de base de datos o de servicios externos quedan registrados y no producen resultados falsos.

### 3. Registrar automáticamente las muertes todos los días

**Estado:** nuevo · pendiente; bloqueado hasta completar la fase 2.

**Dependencias:** catálogo e identidades canónicas de personas (completado) y base confiable para trabajos programados (fase 2).

**Objetivo:** detectar cada día los fallecimientos de las personas incluidas en las listas y actualizar el juego sin depender de una carga manual diaria.

**Primera versión propuesta:**

1. Ejecutar una tarea diaria, independiente del tráfico web, en una zona horaria configurable.
2. Consultar en lotes los identificadores Wikidata de las personas usadas en listas.
3. Usar la fecha de fallecimiento de Wikidata (`P570`) como fuente inicial; consultar también la fecha de nacimiento (`P569`) cuando haga falta calcular la edad al fallecer.
4. Si hay un fallecimiento confirmado por la fuente, guardar fecha, fuente y momento de verificación; actualizar el estado de la persona y los registros de las listas.
5. Recalcular edad y puntaje con las reglas existentes, y reflejar los cambios en el leaderboard.
6. Dar al administrador una forma de corregir o revertir un dato erróneo, dejando registro del cambio.

**Resguardos y operación:**

- La tarea debe ser idempotente: repetir una ejecución no crea eventos duplicados ni suma puntos dos veces.
- Una respuesta incompleta, un timeout o un límite de Wikidata no deben interpretarse como confirmación de vida o fallecimiento.
- Registrar última ejecución, cantidad de personas verificadas, cambios aplicados y errores.
- Reintentar fallos transitorios respetando los límites de la fuente y permitir recuperar una ejecución perdida.
- Evaluar una segunda fuente o revisión administrativa para casos dudosos; Wikidata puede contener errores o actualizarse con demora.

**Criterios de aceptación:**

- La tarea corre automáticamente cada día en producción y puede ejecutarse manualmente en pruebas.
- Las pruebas cubren persona viva, fallecimiento nuevo, fallecimiento ya registrado, dato faltante, error de API y reejecución idempotente.
- Un fallecimiento detectado actualiza correctamente edad, puntaje y leaderboard; un error externo no altera resultados.
- El administrador puede auditar y corregir una detección.

### 4. Permitir partidas públicas y privadas

**Estado:** pendiente · lista para diseñar.

**Dependencias:** arquitectura base y personas estandarizadas (completadas). Conviene implementar después de definir migraciones.

**Alcance:**

- Crear sesiones/partidas con dueño, nombre, visibilidad y deadline propio.
- Permitir invitaciones o enlaces de acceso para partidas privadas y descubrimiento/ingreso a partidas públicas.
- Definir roles, permisos, salida de participantes y comportamiento al cerrar una partida.
- Separar listas y leaderboard por partida sin cambiar el juego global existente.
- Definir reglas para que el dueño administre la partida sin poder alterar predicciones ajenas.

**Criterios de aceptación:**

- Un usuario solo ve y modifica partidas y predicciones para las que tiene permiso.
- Cada partida respeta su propio deadline y no modifica la lista global.
- Los deadlines, invitaciones y permisos tienen pruebas de autorización.

### 5. Abrir un canal de ideas y recomendaciones

**Estado:** pendiente · bloqueado hasta completar la fase 1.

**Alcance:**

- Empezar con una opción simple para enviar sugerencias o reportar problemas por email.
- Después evaluar un foro o tablero de ideas con categorías, votos, moderación y reglas comunitarias.
- Proteger el canal contra spam y definir quién responde y cómo se cierran las propuestas.

**Criterios de aceptación:**

- El usuario sabe dónde enviar una idea y recibe confirmación de que fue enviada.
- Los reportes no exponen datos privados de otros usuarios.
- Si se incorpora un foro, existen herramientas y responsables de moderación.

### 6. Configurar un dominio propio

**Estado:** pendiente · bloqueado hasta completar la fase 2.

**Alcance:**

- Elegir y registrar el dominio.
- Configurar DNS, HTTPS y el dominio en el proveedor de hosting.
- Actualizar URLs de OAuth, cookies, proxy de confianza y documentación de despliegue.
- Verificar redirecciones, certificados y renovación automática antes de anunciar el dominio.

**Criterios de aceptación:**

- La aplicación funciona por HTTPS en el dominio final y redirige correctamente el tráfico no seguro.
- Login normal y Google OAuth funcionan con las URLs de producción.
- La URL de Railway deja de ser necesaria para el uso normal.

## Orden recomendado

1. Mejorar la UI y definir migraciones/operación como trabajo de base.
2. Terminar la base de escalabilidad necesaria para tareas confiables.
3. Implementar el registro diario automático de fallecimientos.
4. Diseñar e implementar partidas públicas y privadas.
5. Abrir primero el canal de sugerencias por email; evaluar el foro con la comunidad.
6. Configurar el dominio propio y validar el despliegue de producción.

## Decisiones pendientes

- Confirmar la zona horaria y hora de ejecución diaria.
- Definir si Wikidata (`P570`) alcanza como fuente para automatizar el registro o si se requiere corroboración adicional.
- Definir qué hacer cuando la fuente corrige o elimina una fecha de fallecimiento ya registrada.
- Elegir el proveedor de hosting y dominio para el despliegue final.
