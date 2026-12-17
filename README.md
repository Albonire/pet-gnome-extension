# Bibi Desktop Pet

Bibi es una gata animada para el escritorio GNOME. Descansa en la esquina inferior derecha, sigue el cursor con la mirada y realiza acciones tranquilas. Incluye paseos cortos y lentos, sueño, acicalamiento y controles en el panel.

## Demostración

Bibi Natural v5 incluye 236 fotogramas en 22 secuencias. La primera animación recorre las 16 direcciones de la mirada. En el escritorio, Bibi elige la dirección según la posición del cursor.

![Bibi mira en distintas direcciones](demo/mirada.gif)

![Bibi realiza varias acciones](demo/acciones.gif)

### Vídeo de la versión anterior

Esta grabación muestra cómo interactuar con Bibi en GNOME Shell, abrir el menú del panel y activar la exploración.

![Demostración de Bibi Desktop Pet en GNOME Shell](demo/demo.webp)

[Ver el vídeo completo en 1080p](demo/demo.mp4)

## Requisitos

- GNOME Shell 51, probado en la versión 51.2.
- Las herramientas `gnome-extensions` y `zip`.

La extensión usa el monitor principal. La configuración de tamaño, visibilidad y seguimiento vuelve a sus valores iniciales al reiniciar la extensión.

## Instalación

Descarga o clona este repositorio y ejecuta desde su carpeta:

```sh
mkdir -p dist
gnome-extensions pack extension --extra-source=animaciones.json --extra-source=sprites --extra-source=tiras --out-dir=dist
gnome-extensions install dist/bibi-pet@local.shell-extension.zip
```

Cierra sesión y vuelve a entrar para que GNOME detecte la extensión. Actívala con:

```sh
gnome-extensions enable bibi-pet@local
```

También puedes activarla desde la aplicación Extensiones. Para reemplazar una instalación previa, desactívala y agrega `--force` al comando de instalación. Después cierra sesión y vuelve a entrar.

## Uso

Abre el menú **Bibi** del panel para mostrarla, cambiar su tamaño, seguir el cursor y elegir acciones. Puedes hacer clic sobre ella, arrastrarla, usar el botón central para saltar y el botón derecho para abrir el menú.

Después de dos minutos sin movimiento del cursor puede explorar. En el tamaño predeterminado camina unos 16 píxeles por segundo en ambos sentidos. Vuelve a su esquina después de cada paseo y deja pasar al menos ocho minutos entre salidas automáticas. La opción de seguir el cursor mantiene el seguimiento hasta que la desactives.

## Desinstalación

```sh
gnome-extensions uninstall bibi-pet@local
```

## Recursos gráficos

Las ilustraciones de Bibi y sus animaciones forman parte de este proyecto. Consulta al titular del proyecto antes de reutilizarlas.
