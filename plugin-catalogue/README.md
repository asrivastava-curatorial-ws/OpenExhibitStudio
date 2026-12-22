# Plug-in catalogue (examples)

The plug-ins in this folder are the catalogue that comes with OpenExhibit (Studio ▸ Plug-ins ▸
Catalogue ▸ *OpenExhibit examples*). Each folder is a plug-in; `scripts/make-plugin-catalogue.mjs`
packs them into `public/plugin-catalogue/` (one `.oexplugin` each and `catalogue.json` with their
SHA-256), which is what the app serves:

    node scripts/make-plugin-catalogue.mjs

They are also examples of plug-ins with permissions and settings (docs/PLUGINS.md).
