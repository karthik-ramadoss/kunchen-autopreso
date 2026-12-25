# Hindi and Telugu native fixed-width text

This extension permits bounded NFC Hindi (Devanagari block) and Telugu
(Telugu block) fixed-width source through native font family 5 (Excalifont's
existing fallback stack). It does not broaden arbitrary scripts, permit
orphan signs, mix scripts within a grapheme, or introduce a new renderer.

- Source remains the exact original NFC text. Geometry and the actual native
  converter's existing default line layout stay authoritative.
- For each script, host-local fallback is limited to audited named regular
  faces (Noto Sans Devanagari, Noto Sans Telugu, or Nirmala UI) and their
  observed cmap block coverage. The offscreen identity probe requires real
  font presence and exact native-stack/explicit-family glyph and shaped-run
  width and pixel equality in geometric-precision mode. That mode removes
  platform fallback advance-rounding differences from the identity comparison
  only; it does not change native drawing geometry or rendering. The normal
  native readiness checks and no-download boundary remain in place.
- Native line breaks must retain whole original grapheme clusters. If a
  host's native line breaker splits a conjunct or dependent vowel at a
  particular width, the adapter rejects that operation without changing the
  scene. Try a wider width. The adapter does not invent alternate wraps.
- Editable local source import verifies the same host's actual ready font,
  native line layout, geometry and original text. Cross-host line breaks can
  differ; arbitrary native line layouts and identical cross-platform rendered
  pixels are not promised.
- In ordinary sessions there is no silent switch: on Windows, existing Nirmala UI scenes keep their native appearance. If the selected licensed faces do not match, SVG export is refused; use native PNG or editable source instead.

### Portable SVG, including Hindi and Telugu

For a **new** local presentation, run `autopreso --dots-portable-indic --dots-local-control` (omit the last option if local commands are not wanted). This opt-in drawing process registers the two bundled, digest-checked Noto Sans regular faces in this browser document **before** any scene is drawn. No OS fonts are installed. The default Excalifont selection (native ID 5) still draws Latin with Excalifont, but uses those Noto faces for Devanagari and Telugu. Other text families and legacy canvases are not converted. Both font files and their [OFL licence](../public/fonts/indic/OFL.txt) are packaged unmodified. Source identities: Noto Sans Devanagari 2.001, 229,336 bytes, SHA-256 `79a470365ccb210fa3c7d8d8ff2e005ef9d983cfd067f735a0caf7e15070ca9f`; Noto Sans Telugu 2.001, 194,732 bytes, SHA-256 `cb3165071121b1e80c55a041d0c1f79b3bbc68e4b0eab37b0d881958dfc3ed7a`. Rendering cannot start if either installed application asset differs. Only local app assets are read.

Select any additional exact licensed native font files used in the scene (including the native Latin Excalifont shard for Latin, spaces or punctuation), then **Download portable SVG**. The Noto pair is already available in this mode. The output contains real selectable/searchable SVG text plus only the needed approved faces and their licence notices, not glyph outlines or a screenshot. Excalidraw's editable source remains a separate download. Native glyph geometry and each character's SVG start/end positions must agree before export. Failing a check never silently substitutes a font. A native-mode host whose actual rendering matches the exact selected Noto files can also export without the new profile; this is not a generic licence to embed system fonts or change Nirmala-based work.

Saved portable-profile editable documents containing relevant text carry a v1 profile tag: reopen them in that same profile. Importing a legacy Indic document into the Noto profile (or a tagged document into the default profile) is refused rather than changing its appearance, including bound labels and imports where the native default font family is left implicit. Both visible and original text are checked. Other applications need not understand AutoPreso's profile tag: use the portable SVG for independent viewing. Uniform wrap or glyph coverage in arbitrary scripts, other font families or non-SVG-capable viewers is not claimed.

### Portable Indic v2: Tamil alongside Hindi and Telugu

Use a **new** process with `autopreso --dots-portable-indic-v2 --dots-local-control` when Tamil must be portable alongside Hindi/Telugu. The v1 option stays available, with its original font set; ordinary native mode still uses its original system fallback. V2 adds unmodified Noto Sans Tamil Regular 2.001 (2017 Google Inc., 72,608 bytes, OFL 1.1, SHA-256 `a7bb7f92f165479af2f0556c4fd669b74c5959f464f603e18389b532f4d07a71`), exact script-block registered and verified before the first render. For Latin, punctuation and spaces select the exact licensed native Latin shard as before. All used faces must match source geometry and glyphs before the SVG is saved.

V2 exports the distinct `noto-indic-v2` profile tag when its font selection affects text. Existing native and v1 Tamil documents cannot silently enter v2, and affected v2 documents cannot silently enter those modes; use their source profile or deliberately create a new v2 scene. V1 and v2 share identical licensed Hindi/Telugu faces, so documents with no v2-affected Tamil are compatible across the two portable profiles. An actual measured import still has to pass all native-document checks. No legacy font embedding, new arbitrary script, Tamil supplement, all viewers or arbitrary fixed-width native layout is claimed.

### Bundled font source and licence

These exact unmodified original binaries are from the [official notofonts/noto-fonts source at commit 47a27ccc](https://github.com/notofonts/noto-fonts/tree/47a27ccc0d96153c69dbfdd774d86061188af47e/hinted/ttf). The original [upstream SIL OFL 1.1 licence](https://github.com/notofonts/noto-fonts/blob/47a27ccc0d96153c69dbfdd774d86061188af47e/LICENSE) is Git blob `c82d72e422e2d08c5ab439b6bac7c2177ea0c565`; its umbrella copyright and each binary's original face-specific copyright are retained in the bundled notice and embedded SVG CSS.

| Face | Exact source path at that commit | Git blob SHA |
|---|---|---|
| Devanagari | `hinted/ttf/NotoSansDevanagari/NotoSansDevanagari-Regular.ttf` | `cb4957abcac15bb70cceabf9f049efd2bded4bf9` |
| Telugu | `hinted/ttf/NotoSansTelugu/NotoSansTelugu-Regular.ttf` | `e67159ee90ba9217126e9fe803263d8e038d9413` |
| Tamil | `hinted/ttf/NotoSansTamil/NotoSansTamil-Regular.ttf` | `d4f61145efd01c96cfae17b8053ce7ae6c68b8ca` |

The app's MIT licence does not replace the independent bundled-font OFL terms. No other system font binary is redistributed.
