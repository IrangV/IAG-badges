# UX/UI direction

A workshop for organizers: a stable side navigation, the field library on the left, the badge in the centre and properties on the right. On a narrow screen, the badge comes first, then the tools and the properties follow one another down the page.

Blue gradient palette (navy `#1e3a8a` → blue `#2563eb` → sky `#0ea5e9`, very pale blue backgrounds), with gradients reserved for primary actions, the sidebar and the page background; red and amber stay reserved for errors and warnings. Opaque surfaces, restrained hierarchy, system typography and consistent SVG icons. The primary action is saving; preview, duplication and export are secondary. Future modules are informational and do not simulate working screens.

Searches of the ui-ux-pro-max catalogue returned marketing page layouts rather than an editing workshop. No result was retained as a verified system; the layout applies the general accessibility and interaction recommendations of the provided skills. The Ionic skill guides touch adaptation; the frontend stays in native Angular, with no Ionic dependency needed for this desktop tool.

Alternatives to drag-and-drop: numeric position and size, moving with the arrow keys with an accelerated step via Shift. Visible focus, accessible field names, status announcements, a sign-in form in a native dialog with modal focus management, reduced motion and undoable deletion.

References consulted: [Angular](https://angular.dev/overview), [Web Interface Guidelines](https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md), local Angular, Ionic Design and UI UX Pro Max skills.

Validation performed: strict Angular build and API tests. The built-in browser could not reach the local Windows server; the visual review, touch testing and AXE audit remain to be done in a local browser.
