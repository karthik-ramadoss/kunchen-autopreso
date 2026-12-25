<h1 align="center">autopreso</h1>

<p align="center">
  <a href="https://github.com/kunchenguid/autopreso/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/kunchenguid/autopreso/ci.yml?style=flat-square&label=ci" /></a>
  <a href="https://github.com/kunchenguid/autopreso/actions/workflows/release-please.yml"><img alt="Release" src="https://img.shields.io/github/actions/workflow/status/kunchenguid/autopreso/release-please.yml?style=flat-square&label=release" /></a>
  <a href="https://www.npmjs.com/package/autopreso"><img alt="npm" src="https://img.shields.io/npm/v/autopreso?style=flat-square" /></a>
  <a href="https://img.shields.io/badge/platform-macOS-blue?style=flat-square"><img alt="Platform" src="https://img.shields.io/badge/platform-macOS-blue?style=flat-square" /></a>
  <a href="https://x.com/kunchenguid"><img alt="X" src="https://img.shields.io/badge/X-@kunchenguid-black?style=flat-square" /></a>
  <a href="https://discord.gg/Wsy2NpnZDu"><img alt="Discord" src="https://img.shields.io/discord/1439901831038763092?style=flat-square&label=discord" /></a>
</p>

<h3 align="center">Let the whiteboard whiteboard itself.</h3>

<p align="center">
  <img src="https://raw.githubusercontent.com/kunchenguid/autopreso/main/assets/autopreso.png" alt="autopreso whiteboard hero screenshot" width="960" />
</p>

> [!WARNING]
> autopreso is in **alpha** and under active development. Expect rough edges, breaking changes, and the occasional weird drawing. Bug reports welcome.

You wanted to give the talk, not build the deck.

autopreso runs a local web app with a live Excalidraw canvas and a listening agent.
You speak; transcripts stream to a model; the model draws, labels, and rearranges the whiteboard in real time.
Stage a few seed elements, hit start, and present.

- **Hands free** - your speech drives an agent that edits an Excalidraw scene as you talk, no clicking required.
- **Bring your own model** - use your OpenAI API key or Codex subscription. Auto Preso itself is completely free and open source.
- **Can run locally** - use Moonshine for transcription and Ollama for the agent and you get a fully local setup.

## Quick Start

```sh
$ npx autopreso              # boots the server, opens the browser
autopreso listening at http://127.0.0.1:3210

# In the browser:
# 1. Drop reference materials onto the staging canvas (title, agenda, etc).
# 2. Pick your microphone, transcription model, agent model, and optional Agent instructions.
# 3. Click "Start Preso" and start talking.
```

## Install

**npm (recommended)**

```sh
npm install -g autopreso
autopreso
```

**npx (no install)**

```sh
npx autopreso
```

**From source**

```sh
git clone https://github.com/kunchenguid/autopreso.git
cd autopreso
npm install
npm start
```

## Local text-input adapter (opt-in)

This local Dots adaptation accepts explicitly pasted speaker transcript turns in
AutoPreso's own browser and existing presentation-agent queue. It is not an
upstream voice-to-text feature or an automatic Dots call connector.

From this checkout run `npm start -- --text-input` (use `--no-open` too if
needed). Text mode uses a separate initially unconfigured settings file,
`~/.config/autopreso/settings-text-input.json`. Configure an authorized agent
in the status panel before starting a presentation; no existing Codex settings
or environment API key is automatically imported. Starting a presentation
primes the selected agent and may incur model usage. This mode does not make
the downstream agent free, and does not change the original audio mode. The upstream
settings store's POSIX 0600 permission assertion does not hold on Windows; do not
persist real API keys in this local trial until Windows credential storage has been
separately qualified.

Start Preso, wait for agent warmup, then paste one transcript turn into
**Transcript turn** and explicitly submit it. The input is capped at 8192
characters. Wait for the accepted turn to finish before sending the next one;
if submission is uncertain, retry the unchanged draft rather than repeating
it as a new turn. No microphone, Moonshine or OpenAI Realtime STT is initialized.
The server stays on IPv4 loopback, accepts same-origin browser submissions
only, and does not provide a public or remote transcript ingestion service.

## Native Dots drawing mode (opt-in)

For a no-provider local workflow, run `npm start -- --dots-drawing` from the
adapted checkout. This is a separate mode: no settings profile, model agent,
agent warmup, microphone, or STT is started. The original audio and text-input
profiles are unchanged. Start the local presentation, then paste a JSON array
of explicit drawing operations into **Drawing operations** and click
**Apply drawing batch**. Dots can prepare and paste the operations through the
same local browser. The app supplies the current connected session, generation,
scene revision, and idempotent request ID; it will reject disconnected or stale
submissions, and never replay drafts on reconnect.

The initial supported operations are bounded rectangles with native labels,
directed connectors between distinct existing boxes, and moves of existing boxes.
Example first batch:

```json
[
  {"type":"add_box","id":"a","label":"First","x":0,"y":0,"width":180,"height":80},
  {"type":"add_box","id":"b","label":"Second","x":320,"y":0,"width":180,"height":80},
  {"type":"connect","id":"ab","from":"a","to":"b"}
]
```

After observing the accepted revision, a second batch may be
`[{"type":"move","id":"b","x":400,"y":160}]`.
The local form uses the original line-based edit reducer and Excalidraw renderer;
connectors retain native endpoint bindings. The displayed scene and rendered
native summary report current revision and bindings. Live canvas gestures are
view-only in this mode so unvalidated raw scene edits cannot race native Dots
batches; change the diagram through the batch form or reset the session. Limits:
32 operations per batch, 128 elements per scene, 256 accepted batches per
presentation, bounded coordinates and label lengths, unique element IDs, and
no arbitrary element JSON. No public network service is added. Reload requires
a fresh local session observation; an old server generation or closed browser
connection cannot submit turns.

### Typed drawing primitives and style

The drawing and local command forms accept the same revisioned typed operations.
The following operations are available in addition to the existing add_box,
connect, move and route_connector:

~~~json
[
  {"type":"add_shape","id":"decision","kind":"diamond","x":0,"y":0,"width":240,"height":140,"label":"Gate","labelStyle":{"fontSize":18,"fontFamily":2},"style":{"strokeColor":"#334455","backgroundColor":"#ffddee","fillStyle":"solid"}},
  {"type":"add_shape","id":"note","kind":"rectangle","x":380,"y":0,"width":200,"height":120,"style":{"roundness":"round"}},
  {"type":"add_text","id":"caption","x":0,"y":250,"text":"Standalone caption","typography":{"fontSize":20,"fontFamily":2}},
  {"type":"add_line","id":"poly","kind":"line","points":[[0,400],[100,430],[180,400]],"style":{"strokeStyle":"dotted"}},
  {"type":"add_line","id":"free-arrow","kind":"arrow","points":[[300,400],[450,440]],"heads":{"start":"circle","end":"triangle"}},
  {"type":"resize","id":"decision","width":280,"height":160},
  {"type":"set_label","id":"note","label":"New note","labelStyle":{"fontSize":16}},
  {"type":"set_text","id":"caption","text":"Edited caption","typography":{"fontFamily":3}},
  {"type":"set_style","id":"poly","style":{"strokeWidth":4,"opacity":70}},
  {"type":"set_arrowheads","id":"free-arrow","heads":{"end":"bar"}}
]
~~~

- Shapes: rectangle, ellipse, diamond; optional plain label; minimum 64 and
  maximum 1000 dimensions. New/edited labels are conservatively checked against
  available interior size; enlarge the shape or reduce the label/font rather
  than allowing native auto-expansion to invalidate server geometry. Legacy add_box stays accepted; if its old permissive label expands the native shape, the stricter structural receipt explicitly remains unconfirmed. Label IDs
  are reserved internally and independently bound to stable shape IDs.
- Text: plain text up to 160 characters (up to eight lines), bounded font size
  12–64, supported Excalidraw 0.18.0 font IDs 1, 2, 3, 5–9, left/center/right
  alignment, stroke color/opacity. Shape labels allow up to 80 characters.
  Text metrics are native font measurements; standalone positions and typography
  are verified, not a guessed exact pixel font width.
- Lines and arrows: 2–32 points (1–31 nonzero segments) in absolute scene
  coordinates; the server converts to native relative points. Arrowheads are
  typed native choices; plain lines reject arrowheads. Existing bound connectors
  accept optional style and heads; route and heads/style survive endpoint moves
  and resize. Use connect with rectangle, ellipse or diamond endpoints.
- Styles: strict hex strokes, shape fill colors (hex or transparent), fill
  solid/hachure/cross-hatch/zigzag, stroke solid/dashed/dotted and integer width
  1–8, roughness 0–2, opacity 0–100. Round/sharp corners where meaningful.
  Rectangles and images also accept `"roundness":{"radius":24}` for a
  finite native adaptive pixel cap from 0 through 250, including fractional
  values. The effective corner radius is min(cap, short side / 4); resizing
  changes the effective radius, not the cap. Explicit zero differs in stored
  metadata from sharp/null or default round (32px cap). Diamonds and ordinary
  lines/arrows use native proportional rounding only. Unsupported adaptive
  cap, rounded elbow and ellipse requests reject rather than silently default.
  Text style is stroke color/opacity only; use typography for fonts.
- Copy actual typed appearance from one source to explicit compatible targets
  with `{"type":"apply_style_from","sourceId":"source","ids":["targetA","targetB"]}`.
  Shape-to-shape, line/arrow-to-line/arrow, and freehand-to-freehand are
  supported; native defaults reset old optional styles. Arrowheads copy
  only between arrows; incompatible roundness resolves to the destination's
  native shape type or sharp where unsupported; same-type rectangle copies
  retain the exact adaptive cap. Existing bound shape or arrow labels
  copy fonts, horizontal alignment, stroke color and opacity when the source
  has a label, retaining target text, vertical alignment and wrapping.
  Unpaired target labels keep their prior appearance. Invalid label fit,
  incompatible target types, locks and mixed invalid requests reject
  atomically. No external clipboard, geometry copy or hidden selection.
  Standalone text-to-standalone text copy uses the same explicit operation.
  Source font size/family, alignment, color and opacity copy, including
  native defaults. Target original text, position, angle and auto/fixed-width
  intent remain unchanged; native candidate measurement supplies target
  geometry, and qualified fixed-width font changes reflow at the same width.
  Geometry-changing grouped text requires explicit ungrouping. Fixed-width
  reflow retains the existing verified font/script limits. Geometry-changing
  connector-bound text copy measures all affected endpoints before rebuilding
  connector geometry. Color/opacity-only edits preserve unchanged routes.
- Move supported shapes, standalone text and unbound paths. Move a bound arrow
  by moving its shapes. Resize supported shape geometry and recompute the
  original bound connectors. set_label accepts null to remove the label;
  set_text and set_arrowheads edit only their semantic element types.
- Transfer existing standalone text into an empty shape or arrow with
  `{"type":"bind_text","id":"container","textId":"note"}`.
  This preserves the standalone text's ID, original text, font and stroke
  appearance; native binding centers and wraps the text. The text ID is
  reserved while bound (including other element/group IDs and imports).
  `set_label` edits retain the ID; duplicate makes a distinct bound-label
  ID. Native editable document import preserves safe source label IDs
  unless remapping is required to avoid a collision.
- Release a label with `{"type":"unbind_label","id":"container"}`;
  native-generated labels additionally require an explicit unused
  `newId` for the standalone object. Previously standalone text restores
  its original ID, not a newly created identity. Release is one
  revision-fenced measured operation: the current renderer supplies the
  native label position and prospective standalone dimensions from its
  original text. Release preserves the former native paint slot and explicit
  frame membership; an explicit layer operation is needed to raise the text.
  Retain typography; no caller-supplied placement or
  guessed metrics. Grouped text must first be ungrouped; frame scope
  must be compatible; locked elements, existing text endpoint connectors,
  occupied IDs, label overflow, stale or unavailable measurements reject.
  Undo restores the prior ownership and geometry.
- An arrow can carry one native bound label using the same typed
  `set_label` operation. Text, font family/size, color and opacity are
  bounded; arrow text wraps by default and stays at the renderer-owned
  middle of the arrow with center/middle alignment. The label follows
  endpoint moves, route changes, fixed elbow lanes and duplication
  (new reserved label ID). Remove with `label:null`. Native editable
  documents preserve reciprocal arrow label bindings and source text.
  Two-point, sharp multi-point and odd-vertex rounded paths use the
  native vertex/segment midpoint contract. Rounded even-vertex arrows
  use the actual native Bézier label placement; the browser snapshots
  fresh native projected geometry before rendering and checks the actual
  renderer afterward. A bounded stable native curve seed preserves
  repeatable appearance; on native document import the source seed and
  label rectangle must agree with the actual native receipt. A mismatch
  does not receive a positive render acknowledgement and cannot be
  exported; undo or replace the document. No guessed label position
  or implicit enlargement of arrow geometry.
- All operations retain current enrollment, revision and request fences,
  128 semantic element limit, <=32 operations per batch and finite coordinate
  bounds ±10000. Shape spacing remains the default. Specify
  `allowOverlap: true` on add/move/resize/rotate/flip/align/distribute/duplicate
  (including whole-group transforms) when deliberately layering shapes or
  reducing the 16-unit spacing. Only conflicting pairs touched by that
  operation are admitted; separation or deletion expires each exception.
  Other shapes keep their normal spacing; connector routing, bounds, locks
  and frame membership still apply.
- Shape `labelStyle` supports `verticalAlign` (top/middle/bottom)
  and `wrap: true` for native word wrapping within the inscribed, padded
  rectangle. Requested shape dimensions remain authoritative; too-large
  text rejects rather than silently enlarging the shape. These are not
  standalone-text properties.
  A malformed or invalid mixed batch must leave scene and revision unchanged.

### Typed geometry and selection edits

The current authoritative scene supports the following additional bounded
operations. Each uses explicit element IDs and the same revisioned batch
interface. No hidden native selection state or arbitrary geometry is accepted.

~~~json
[
  {"type":"rotate","id":"decision","degrees":45},
  {"type":"resize","id":"poly","width":200,"height":100},
  {"type":"resize_text","id":"caption","fontSize":30},
  {"type":"flip","ids":["poly"],"axis":"horizontal"},
  {"type":"duplicate","items":[{"id":"decision","newId":"decision-copy"}],"dx":0,"dy":500},
  {"type":"align","ids":["decision","decision-copy"],"mode":"left"},
  {"type":"distribute","ids":["a","b","c"],"axis":"vertical"},
  {"type":"delete","ids":["decision-copy"],"cascade":true}
]
~~~

- Rotate a single shape or standalone text about its center by the requested
  bounded degrees, or transform an unbound path about its own bounds center.
  Native shape/text angle and bound label angle are verified. Rotated outline
  calculations preserve bound straight/elbow connectors when their shape
  changes; direct transformation of bound arrows is prohibited. Straight and
  compatible ordinary elbow connectors support explicitly admitted images,
  frames and existing auto-size or qualified fixed-width standalone text.
  Image/frame moves and resizes and rotated image/text poses rebuild reciprocal
  native bindings. Measured text endpoints require fresh current native measurements,
  including manual lane edit/release; their actual rectangle determines the route.
  Create and render the text first, then connect as one measured operation.
  Current move/rotate and endpoint movement remeasure affected text. The
  accepted connector stores only derived dimensions for actual native
  receipt/reconnect; never provide dimensions as input. Content/font/size
  edits, compatible fixed-width reflow and complete-group/selection scaling
  derive fresh prospective native measurements and rebuild all affected
  connectors atomically. Duplicating previously bound standalone text
  uses the same correlated native measurement request, with current source
  and exact translated candidate ID/geometry observed separately. The
  candidate must retain the source content, font, fixed-width wrapping and
  native dimensions; no caller widths or stale geometry. Explicitly copy
  both endpoints and their connector to recreate reciprocal bindings
  with remapped label and endpoint IDs. A text-only copy does not copy its
  exterior connector. Native file export and
  public native reopen retain bindings; typed staged document re-import of
  text-bound connectors requests a separate fresh candidate measurement before preview and remaps observations by source ID; only source dimensions that agree with actual native observations are admitted.
- Resize shape dimensions 64–1000; resize unbound path dimensions 0–10000
  without inventing a previously zero axis or collapsing an existing one.
  Paths scale about bounding top-left; text resizes by native font size
  12–64 via resize_text, not an asserted pixel text box. Native font metrics
  remain renderer-owned.
- `set_path_points` replaces the ordered world-coordinate vertices of an
  existing unbound line or arrow (2–32 integer points, no zero-length
  segment). This is the explicit add/move/remove-vertex operation.
  ID, style, arrowheads and membership stay intact; individual edits to
  grouped paths, locked elements, bound arrows and ink are rejected.
- Flip explicitly selected shapes, measured standalone text and unbound paths about the horizontal
  (left/right) or vertical (top/bottom) midpoint of their combined bounds.
  Symmetric shape geometry reflects without mirrored text; bound labels stay
  readable and follow the reflected angle. Standalone text is not mirrored.
- Delete explicit IDs, with incident bound connectors rejected unless selected
  themselves or cascade:true explicitly authorizes their removal. Internal
  bound labels disappear with their containers.
- Duplicate explicit source/new-ID pairs with offset. A duplicated bound
  connector must include explicit copies of both endpoints; no implicit
  external reference duplication. Bound label IDs derive from new shape IDs.
  `duplicate_structure` explicitly copies a complete group or frame, with
  `items:[{id,newId},...]`, `groups:[{id,newId},...]`, and integer `dx,dy`.
  Supply every selected frame child and internal connector and every nested
  group map. New IDs must be one-to-one and unused across both namespaces.
  Copies retain nesting, labels, internal bindings, copied-frame membership,
  visual order and translated compatible ordered fixed routes. A complete group copied
  without its frame is independent. External connectors are unchanged.
  Previously confirmed internal overlap pairs remap to copied IDs only; overlap
  against existing shapes is not implicitly authorized.
  Locked originals/parent frames reject the batch; accepted copies are
  unlocked. Admitted images in structured copies preserve asset ID, crop, mirror,
  angle and appearance without duplicating or reading raster bytes. Nested frames
  remain unavailable.
- Align selected shapes/images/paths/measured standalone text left/right/top/bottom
  or center_x/center_y to their combined bounds. Complete explicitly selected
  outer groups are rigid units; individual ungrouped objects are independent
  units. Distribute three or more explicit units using equal gaps on the
  horizontal/vertical axis, deterministically sorted along that axis. Alignment and distribution use actual canonical rotated shape outline
  bounds and unbound path points. Standalone text uses the current native
  renderer's measured unrotated dimensions, with rotation accounted for in
  layout bounds. Semantic `x`,`y` remain the text rectangle's top-left,
  including center/right text alignment, rather than the native constructor's
  alignment anchor. Shape/path outer-group transforms are documented below. Existing distinct-shape spacing and finite
  bounds checks may reject unsafe overlaps; failed multi-element edits remain
  atomic.

Legacy add_box retains its permissive size/label-length acceptance but actual
native shape auto-expansion is explicitly unconfirmed rather than claiming
matching geometry. As of the typed primitive layer, new and edited plain labels
reject ASCII control characters (including tabs), normalize CRLF to LF, and
limit to eight lines; old unusual-string live content is not silently migrated.
No existing live presentation is modified by a candidate development checkout.

The native renderer acknowledgment now compares explicit styling, shape
dimensions, stable label IDs and geometry/reciprocal label links, text and
native measured bounds, path points and arrowheads, angles and connector style/
geometry/binding semantics. It remains structural evidence, not a claim about
pixels or every visible UI control. See docs/native-drawing-coverage.md for
the remaining measured-text holds, Stage2 view/history/group layout and
Stage3 local assets; none are enabled by a raw scene update.

### Structured scene operations

The same enrolled local command or visible revisioned form accepts native
freehand drawing, explicit nested groups, frames, layer order and locks.
For example, after creating the distinct shapes `first` and `second`:

~~~json
[
  {"type":"add_freehand","id":"ink","points":[[40,260],[70,290],[120,260]],"pressures":[0.2,0.8,0.4],"style":{"strokeColor":"#123abc","strokeWidth":3}},
  {"type":"group","groupId":"pair","ids":["first","second"]},
  {"type":"group","groupId":"outer","ids":["first","second","ink"]},
  {"type":"add_frame","id":"panel","name":"Panel","x":0,"y":0,"width":700,"height":400,"ids":["first","second","ink"]}
]
~~~

* Freehand is a native editable ink element, not a polyline imitation.
  Supply 2–128 nonrepeating consecutive points; optional pressure values
  must each be within 0–1 and match the point count. Omitting pressures
  uses native simulated pressure. Ink supports move, resize, rotate, flip,
  delete, duplicate and bounded stroke color, width, roughness and opacity.
* Group identifiers are distinct from element IDs; `group` wraps a complete
  existing group or independent elements into another group (maximum eight
  levels, deepest to shallowest). `move_group` takes a groupId and dx/dy
  to translate the complete outer group. `ungroup` removes the named group,
  leaving other levels intact. Grouped individual geometry requires explicit
  ungrouping; complete outer-group geometry is available below. Ordinary standalone text content/typography
  edits may retain grouping and frame membership, but a changed explicit
  font size is geometric and requires ungrouping (identical or omitted size
  is allowed). Bounded text and retained frame containment are checked after
  edits; native measured text dimensions are not treated as canonical.
  Labels inherit their container's structure.
* `add_frame` takes id, name, x/y, dimensions and explicit child ids (empty
  allowed). `set_frame_members` replaces that list; `rename_frame` changes
  its name. Frame children must fit inside and belong to at most one frame;
  transfer by releasing first. Groups remain whole and within one frame.
  Moving a frame moves its children; resizing changes only the boundary
  and must still contain them. Deleting a frame releases rather than erases
  its children. A bound connector belongs to a frame only when both
  endpoints belong to that frame; crossing connectors remain outside.
  Native nested frames and frame rotation/styling are not exposed.
* `set_layer` takes explicit ids and position (front, back, forward,
  backward). It changes semantic element order, preserving the relative
  order of selected elements; labels stay adjacent to their containers.
  Group members must move layers together. Native fractional index order
  is checked after conversion. Frame border order is independent of its
  children; use explicit child IDs when their layer order should change.
* `set_lock` takes ids and locked true/false. An explicit unlock is required
  before modifying a locked element. A locked frame also fences children
  and membership changes; locked connector geometry cannot be implicitly
  rebuilt or erased by a dependent endpoint operation. Unlock first where
  needed. No UI lock checkbox substitutes for server enforcement.
* Duplicating existing drawable elements produces independent clones:
  groups, frame membership and locks are not copied. A bound connector
  still needs explicit new IDs for both endpoints. Duplicating a frame or
  entire group hierarchy is not implicit; build new structure explicitly.

The native summary now includes ink points and pressures, frame bounds/name
and effective children, structure/label structure, semantic layer order and
fractional index verification.

### Complete outer-group geometry

Typed operations target group IDs rather than hidden browser selection:

~~~json
[
  {"type":"rotate_group","groupId":"outer","degrees":90},
  {"type":"scale_group","groupId":"outer","factor":1.5},
  {"type":"flip_group","groupId":"outer","axis":"horizontal"},
  {"type":"align_groups","groupIds":["outer","other"],"mode":"left"}
]
~~~

`rotate_group` accepts -360 to 360 degrees; `scale_group` uses a positive
uniform factor from 0.25 to 4; both pivot around the common canonical group
bounds. Nonuniform scaling of rotated shapes could produce shear that native
shape primitives cannot represent, so it is not exposed. Scale transforms
member positions and dimensions, scales bound-label font size within 12–64
and preserves stroke styles/widths and unbound path/freehand pressure. Shape
dimensions remain 64–1000, coordinate and label-fit limits remain enforced.
`flip_group` reflects about the common horizontal/vertical midpoint; bound
labels stay readable rather than mirrored.

`align_groups` takes at least two distinct outermost group IDs with the same
six alignment modes as individual alignment; `distribute_groups` takes at
least three distinct outermost group IDs and horizontal or vertical axis.
Each group moves as a rigid unit using canonical group bounds; distribution
uses equal nonnegative spacing. If no nonnegative gap fits, only an explicit
`allowOverlap:true` permits the native center-spacing fallback with extreme
units fixed; actual shape-pair overlap remains governed by existing consent.
Without that flag, the operation rejects atomically. Group hierarchy, IDs and order stay intact. Individual
members in a nested group cannot be transformed independently through
these operations; use the outermost group or ungroup deliberately.

### Explicit mixed selection geometry

`align` and `distribute` accept the explicit IDs of every member of each
selected outer group plus independently selected ungrouped elements. They
partition complete outer groups into rigid units. Select at least two distinct
units for align, three for distribute; several members of one group are not
several units. Group ID names are not element IDs. `move_selection` takes
`ids`, `dx` and `dy`; `rotate_selection` takes `ids` and `degrees`; `scale_selection`
takes `ids` and uniform `factor` (0.25-4). `flip` uses the same whole explicit
selection. Rotation, scaling and reflection use one shared selection pivot,
not independent sub-group pivots. For example:

~~~json
{"type":"align","ids":["groupMemberA","groupMemberB","standalone"],"mode":"left"}
{"type":"rotate_selection","ids":["groupMemberA","groupMemberB","standalone"],"degrees":90}
~~~

Both endpoints of an explicitly listed bound connector must be selected; the
connector is rebuilt from endpoint geometry, not treated as another rigid unit.
Nonselected incident connectors are rebuilt too; incompatible fixed routes
and locked dependencies reject rather than silently releasing geometry.
`move_selection` and `flip` may explicitly name a frame container, including
its owned children once, even if also named explicitly. Frames keep axis-aligned
bounds and readable names when reflected. Frame containers are not available
for align/distribute/rotate_selection/scale_selection. Framed members can move
only within their existing frame; conservative text containment continues to
apply even when measured actual text bounds provide the positioning pivot.
Partial groups, unknown/duplicate IDs, locked elements or dependent connectors,
implicit frame reassignment and out-of-bounds geometry reject atomically. The
same `delete` supports explicit complete groups and standalone elements;
incident connectors require explicit cascade unless listed, and deleting a
frame detaches unselected children rather than deleting them. Undo/redo uses
existing authoritative snapshots. Mixed measured pivots can generate fractional
shape/text/frame/path poses. For supported native content, editable export and
explicit typed re-import preserve these bounded final positions, dimensions,
vertices and eligible fractional native font sizes; live interactive creation
and edit commands retain their integer input constraints. Native source parser
may normalize an unbound arrow's half-pixel local origin without moving world
vertices; typed re-export restores the original supported native inset. Native
file preview/replace/remapped merge reconstruct the typed final pose rather
than silently round or admit arbitrary raw elements.

Group rotation, reflection and layout support shapes, images, unbound paths (including
native freehand), and existing standalone text with current native measurements.
Uniform group scaling supports shapes, images, paths and standalone text using
current and prospective native text measurements. A text member's font
scales by the requested factor, which must yield an exact integer font size
of 12–64. Fixed-width members also require an exact integer scaled width of
64–1000 and a fresh native-metric candidate wrap in the same request. Its
current measured center is scaled about the whole group pivot, then the
actually measured prospective rectangle is placed about that center.
Native font metrics need not be linear estimates.
Raster images preserve their native asset, crop and reflection signs during whole-group transforms. Translate groups containing standalone text normally.
For any precision layout or rigid transform requiring standalone text bounds,
submit a single operation against the current drawing revision. The server
requests only the required IDs from that exact connected browser and requires
current native text plus a fresh identical conversion after font readiness.
Caller-supplied width/height are not accepted. For group scaling, the
server also derives each exact new font size; the browser converts the
admitted semantic text at that new size without displaying a temporary
scene or estimating dimensions. Missing, outdated, invalid or unconfirmed
current or prospective observations reject before mutation. Actual post-edit
native dimensions must match the prospective measurements for a renderer
acknowledgment; earlier measured dimensions cannot substitute for them. The ordinary scene
update retains its measurement expectations with the exact browser connection,
generation, session and revision; a later unmeasured update cannot reuse them.
The native summary shows the checked IDs and match outcome. Bounds estimates
remain conservative safety checks, not layout geometry. Metrics are target-
browser-specific (including installed fonts/fallback behavior), not a promise
of pixel shape, cross-browser font agreement or arbitrary future-font support.
No metric measurements are persisted in the semantic history. Grouped bound
labels follow the shape, internal and external connectors are rebuilt from
the final endpoints, and the same native binding/style metadata is verified.
All transforms remain atomic with existing lock, frame-containment and
distinct-shape bounds. Frame nesting is not native-supported in the pinned
version, and frame/whole group implicit duplication remains separate.

### Undo and redo accepted scene edits

Submit `[{"type":"undo"}]` or `[{"type":"redo"}]` on the same drawing
batch interface or local command enrollment, with current revision and a
new request ID. Each must be the sole operation in its batch. Undo restores
the preceding whole accepted scene, including ordering, groups, membership,
geometry and lock state; redo restores the undone scene. This is explicit
whole-document history, not an alternate route to change a locked element
arbitrarily. Native canvas remains view-only.

The last 32 accepted edit states are retained in server memory for this
presentation; undo/redo creates a new monotonic revision, never rewinds the
revision number. An accepted new edit invalidates redo; an invalid edit
leaves both history and scene unchanged. Empty history rejects without a
revision. History counts are included in the drawing scene display and
readback. Reconnect to the same live presentation retains it, while reset,
return to staging or new server/session clears it. An uncertain exact retry
uses the original request ID and does not apply twice. No history is
persisted to files or shared across sessions. Existing limits and enrollment
apply, and local commands receive the existing native-render revision receipt.
Original audio and transcript modes remain unchanged.

### Browser-local view controls

The live drawing form or enrolled Windows/Linux local command may submit one
exclusive typed view operation, using the current scene revision and a new
request ID:

~~~json
[{"type":"set_view","ids":["first"],"scrollX":80,"scrollY":-10,"zoom":0.8,"theme":"dark","background":"#ddeeff","grid":true}]
~~~

All properties except type are optional, but specify at least one. Explicit
ids are native selection IDs for viewing (empty array clears them), not
implicit authority for editing; the canvas remains view-only and visual
selection handles are not promised. Scroll X/Y are absolute native canvas
offsets (range -20000 to 20000), zoom is 0.1 to 3, theme is light or dark,
background is a six-digit RGB hex color and grid is a boolean.

~~~json
[{"type":"fit_view","ids":["second"]}]
~~~

Omit ids to fit all current elements. Fit uses the pinned native renderer's
geometry and viewport (no remote links, paths or external contents), with
bounded zoom; a scene too large to fit at the minimum zoom cannot receive
a complete fit confirmation. Native bound labels participate in fit. The
actual applied scroll/zoom and target bounds are checked.

Unlike a scene batch or undo/redo, these view requests do not increment
the scene revision or affect semantic history. They target exactly the
requesting live browser, or the explicitly enrolled browser for a local
command. No other connected tab changes. Native confirmation is separately
correlated to the current generation, session, revision, browser connection,
request ID and enrollment (when local). The original scene-render receipt
cannot confirm a same-revision view update. The browser checks actual
native app state and unchanged canonical-rendered elements. A local command
returns `viewOnly:true`, the unchanged revision, and `rendered:true` only
on that request-specific confirmation; timeout, disconnected/superseded
scene or revoked enrollment is unconfirmed. The bounded confirmation window
is 1.2 seconds; do not assume an unconfirmed view did not apply. Duplicate
exact retries return the historical receipt without reapplying; inspect the
current browser, especially after later view changes. At most 256 view
requests per presentation are retained for idempotency. View requests must
not be mixed with scene/history edits in one batch.

The initiating browser displays the last verified view metadata (not a
server-side app-state dump). View preferences stay local across scene edits,
including explicit pan/zoom chosen while the scene is still empty. Default
first-draw centering runs only when no explicit pan/zoom/fit has established
the browser viewport; theme, background, grid or selection alone do not
disable default centering. Removed IDs are cleared from selection. New presentation, reconnect or
reload resets local view; semantic scene/history persist for the same live
session. No arbitrary application settings, DOM commands, remote sharing,
clipboard or files are exposed by this feature.

### Local image insertion (Stage3A)

In the live drawing form choose a local **PNG or JPEG**, then click **Insert
selected image**. File selection alone does not change the scene. If a
submission response is lost, the pending request ID and submitted revision are
retained in this browser tab (including reload; no file or raster bytes saved
in session storage). A confirmed rejection permits a fresh selection. An
unconfirmed result disables new insertion: choose **Check image outcome** and
inspect the revision and scene. A confirmed acceptance is not an instruction
to reinsert; a later scene may have undone or deleted the accepted element.
Absence at an unchanged revision is still uncertain. Advancing the scene
revision makes an absent earlier request definitively stale. While the original
normalized body remains in memory, **Retry same submission** explicitly reuses
the same request ID and revision; there is no automatic resend. After reload
only the outcome reference remains, not the original image bytes; a new
session never replays an earlier insertion. The browser
reads the selected file only on the explicit insert, checks its raster header
and decodes it locally, then normalizes to PNG without original metadata.
Input is bounded to 8 MiB, maximum 4096 pixels per axis and 8,388,608 pixels;
normalized PNG is at most 1024 pixels per axis and 512 KiB. The server checks
critical PNG raster structure, CRCs, decoded length and scanline filters;
unsupported or oversized images are rejected without a drawing revision.
No paths, URLs, clipboard, SVG, embedded documents or executable formats are
accepted. Original files are unchanged.

The PNG is transmitted only to the existing loopback presentation and stored
once in memory by SHA-256 asset ID. Native rendering receives the referenced
raster through the current live browser scene message; readback includes
metadata, not raster bytes. A new image is initially placed at (0,0); use the
existing typed `move`, `resize` (64–1000 per axis), and `delete` operations on
its generated element ID. `add_image` may reuse an already-admitted asset in
the same session by its opaque `assetId`. An unknown asset ID is rejected.
Native image geometry and matching file bytes participate in the structural
render receipt. That receipt is not a pixel-perfect guarantee; the synthetic
browser fixture independently checks actual visible raster pixels.

The current scene and the bounded semantic undo/redo snapshots retain their
image references (not copies of the image bytes); unreferenced server assets
are retired. At most 32 distinct retained assets and 4 MiB of normalized PNG
bytes per presentation. Move/resize/delete/undo/redo/reload preserve their
references. Reset, staging, or a new presentation clears server asset state.
The browser may retain its native in-memory image cache until closed or
reloaded; erasure of browser cache is not claimed. No file persistence or
external transfer is introduced. Existing typed geometry restrictions remain. The image-specific qualified operations
are insert/reuse, move, resize, delete, frame membership/movement, layer order,
lock/unlock and whole-scene undo/redo. Images also support `rotate`, `flip`,
`duplicate`, `align`, `distribute`, grouping/ungrouping and the existing whole-
outer-group translate/rotate/flip/uniform-scale/layout operations within scene
bounds. Copies reuse the exact admitted asset bytes (no implicit new file),
retain crop/mirror/angle/style and are independent of the source; like other
explicit duplicates, group/frame/lock membership is not copied implicitly.
Use complete `duplicate_structure` with explicit element and group maps to
preserve copied group/frame structure, without duplicating asset bytes.
`set_style` on an image admits opacity and sharp/default-round or explicit
adaptive pixel cap corners only;
color reconstruction or stroke/fill controls are not applicable to rasters.

Non-destructive `set_image_crop` uses a bounded source-pixel rectangle, e.g.
`{"type":"set_image_crop","id":"photo","crop":{"x":24,"y":0,"width":24,"height":32,"naturalWidth":48,"naturalHeight":32}}`
for the right half of an admitted 48 × 32 raster. The registry checks natural
width/height against the actual normalized asset for each edit before mutation;
no caller can supply a replacement asset. Use `crop:null` to restore the full
source. The cut is expressed in original, unmirrored pixel coordinates; display
width/height follow the existing scale (including deliberate earlier aspect
changes). Default placement keeps the current scene center. Optional
`placement:"source"` anchors the original raster in world coordinates, including
mirrored/rotated images, so previously visible retained pixels do not move;
use the same placement on uncrop to restore the full source in that position.
Both dimensions must remain 64-1000. `resize_image` takes one dimension, e.g.
`{"type":"resize_image","id":"photo","axis":"width","size":300,"aspect":"current"}`,
which keeps the current displayed ratio. `aspect:"source"` restores the actual
admitted source (or current crop-region) ratio. It keeps the same unrotated
semantic x/y anchor as existing two-axis resize; the angle, mirror signs, crop
and file identity are unchanged. Out-of-bounds proportional dimensions reject
rather than clamp or distort silently.
An individually cropped/grouped/locked image obeys the existing independent-
geometry and lock rules. Image connectors, other raster editing, filter/color
changes, destructive cropping, and external image retrieval are not qualified.
Editable document import/export is a separate Stage3B capability; rendered
PNG and portable SVG downloads (text conditional on matching local fonts) are the bounded Stage3C capability below.

### Editable native documents (Stage3B)

In the live drawing browser, **Download editable .excalidraw** requests a
local browser download of the exact acknowledged native renderer revision
using Excalidraw 0.18's local serializer. Export rechecks the current
drawing packet and actual renderer, including any expected native text
measurements. A mismatched or stale receipt cannot enable export. It includes current live elements
and their referenced image files, not prior history or stale native image
cache entries. Your browser controls the destination; the app does not
choose an arbitrary filesystem path, upload, or share the document.

To import, explicitly choose a native v2 `.excalidraw` file up to 768 KiB
and click **Preview document**. The preview validates the entire document,
shows proposed incoming IDs, types, positions/relationships, counts,
source-to-allocated element/group/label/asset ID mappings, connector endpoints
and whether each disposition is available. No current drawing
changes. **Confirm merge** adds the validated scene while preserving existing
elements and remaps conflicting element/group IDs. **Confirm replace entire
scene** replaces all current objects, including locked elements, as an
explicit whole-scene operation. Both are one revision and undoable; redo,
asset identity and bounded asset history remain coherent. Preview lists
intentional overlap/spacing exceptions within the selected document, which
are admitted on explicit confirmation. A merge cannot introduce overlap
between the existing and imported scenes. Global caps, missing image
references or unsupported content reject the entire alternative. Discard releases the staged preview; accepted scene
changes invalidate stale previews.

The qualified semantic subset is bounded typed rectangles, ellipses,
diamonds (validated in their final rotated pose), shape labels including native wrapped text and top/middle/bottom alignment, bounded native arrow labels, left/center/right
standalone auto-size text, unbound lines and arrows,
ordinary reciprocal straight and compatible elbow connectors to shape/image/frame/measured standalone text, freehand/pressure,
explicit groups, frames, layers, locks and normalized PNG assets. Safe IDs
are preserved where possible; incompatible/conflicting IDs remap, including
their relationships; safe source label identities are retained, internal
label IDs are generated or remapped only as needed. Text is
reflowed from its native semantic text. Admitted straight and automatic
orthogonal connector paths are recomputed by the canonical reducer and may
change; the imported preview lists the allocated endpoint IDs and route class.
A compatible ordinary elbow with an odd count of up to 29 contiguous fixed
interior segments is accepted only when ordered native indices, source path,
reciprocal endpoint geometry and integer absolute lanes reconstruct through
the existing typed reducer. The preview includes the allocated endpoints
and fixed axis/coordinate (or ordered lane list). Other fixed segments and
unsupported path structures are rejected; an arbitrary
manual detour is not always distinguishable from an admissible automatic
route, and exact preservation of its path is not claimed. Native app view settings, export's
renderer metadata, styling outside the typed subset, custom data and
links are not imported. Standalone native text positions are top-left, including
center/right multiline text; imported source width/height must fit the bounded
measurement contract and match actual native renderer dimensions for a positive
receipt. Import source expectations stay with that exact current revision
across reconnect and clear on the next accepted drawing revision/reset;
a mismatch cannot become an export-positive result merely by reload.
These source dimensions are not canonical layout authority; precision
operations obtain fresh native observations. Auto-size standalone native
visible and original content must agree exactly; document strings that would
be trimmed or otherwise normalized reject rather than silently changing their
text. Every native shape-label geometry, including unwrapped centered
generated IDs, must match its native container placement before staging. An already-wrapped native
fixed-width standalone text element can be imported with bounded integer
width 64–1000, matching original content, and up to 32 native wrapped lines.
The adapter preserves its exact native line breaks and original text using
the pinned public restore function; actual native height and width are
verified before export and after reconnect. Movement and history preserve
that layout. Typed creation accepts `add_text` with `fixedWidth` (integer
64–1000); `resize_text_width` creates or changes a standalone fixed-width
text box, while `set_text` and `resize_text` reflow its content/font. Each
requires one operation at the current revision and an actual browser-native
font measurement. A detached native rectangular label at the requested
text width invokes the pinned renderer's wrapping algorithm; its exact line
content and height must agree with the standalone fixed-width projection.
The temporary measurement shape is never rendered or stored. Excalifont
supports bounded NFC Latin (including ready accented glyphs), Tamil, Arabic,
Greek, Cyrillic, Han, Hiragana/Katakana and Hangul, with explicit newlines,
ordinary/repeated spaces, supported punctuation and standalone emoji clusters.
Every native selectable family (Virgil, Helvetica, Cascadia, Excalifont,
Nunito, Lilita One and Comic Shanns) and the native hidden typed Liberation
Sans ID9 support the verified bounded fixed-width path. Other families
admit bounded Latin/Greek/Cyrillic only where the actual loaded native face
covers the requested glyphs. The authoritative pinned native font identities
supply exact cmap and declared ranges, and the ready registered face and
weight must match. Native local Helvetica uses a measured platform
Helvetica/Arial pixel match with alternate generic fallback controls.
Expanded Excalifont script and CJK glyphs require ready registered native
faces with explicit ranges, including the Xiaolai fallback for CJK; a missing
face rejects without loading an extra font. Do not use that CJK fallback for
other font families; unverified combinations remain held. Unsupported scripts, tabs,
overwide glyphs, mixed unqualified emoji sequences, noncanonical text and
noninteger/out-of-range fixed-width group scale targets remain held rather
than silently substituting layout. Compatible fixed-width
group scaling uses fresh measured wrap and actual post-render verification
alongside any auto-size text and shape/path members. Not arbitrary
multilingual/font parity.
The document-only final-pose importer accepts supported finite fractional
native positions, bounded shape/image/frame dimensions, line/arrow/freehand
world vertices and auto-size standalone/bound-label font size 12-64. Fixed-width
text retains the existing bounded integer width and font/reflow contract.
Source native path origins/extents must agree with their reconstructed typed
vertices; an unbound native arrow's documented terminal half-step is reversed
only with its matching directional signature. Source text dimensions remain
observed renderer expectations, not arbitrary canonical metrics. Live command
schemas remain integer where originally required. Out-of-bounds or malformed
poses, unsupported raw path/roundness, native embedded JPEG/SVG/remote files,
unqualified fixed segments and unsupported connector structures, deleted or
unsupported native elements reject; no silent partial import. Not all
possible native documents or large exported scenes fit the bounded importer.
Current native image files retain normalized content hashes even when the
source native file ID changes. Bounded native image rotation, both mirror
axes, crop, opacity, adaptive roundness and admitted group membership survive
editable roundtrip, including exact adaptive type-3 radius metadata on
rectangles and images (zero included). Unsupported scale, crop mismatch,
out-of-range radius, custom proportional/legacy radius fields and
unsupported element/radius combinations reject the whole import.

If a confirmation response is uncertain, the form retains only its request
ID/session/revision in tab storage (not document bytes) across reload. Check
the original outcome before creating a new import. At the same revision,
absence is still uncertain; an advanced revision makes an absent previous
request stale. Explicit retry reuses the exact confirmation while its
in-memory body and staged preview remain available; no automatic resend.
The typed form and current scene readback remain the source of truth.
No arbitrary path reads, remote URLs, executable/embedded objects or
external transfer are introduced. Rendered export is a separate Stage3C capability.

### Rendered local downloads (Stage3C)

**Download rendered PNG** and **Download portable SVG** use the
pinned Excalidraw 0.18 native export functions on the exact currently confirmed
native scene. The default exports the whole content bounds, including offscreen items, not
the viewport or grid. You can explicitly choose **Selected objects** or
**Selected frame's owned contents** instead. Export-only controls choose 1x, 2x or
3x native scale, nonnegative integer native padding, include/transparent
background, and inherited/on/off frame display, outlines, names and clipping.
The current theme is preserved; the current background color is used when background is included.
The scene, its history, and the browser view/selection do not change. Current
native measurements and actual file identity must match. The result is initiated
as the browser's own local download `autopreso-revision-N.png` or `.svg` (scope
and non-default scale suffixes identify variants); check
the browser's download status. No path is selected by this app, no external
transfer or server storage is added. If the exact current drawing or export
appearance or explicit selected-object set changes during asynchronous rendering,
nothing is downloaded.

Native default 1x output with 10px padding, and all requested scaled outputs,
are bounded to 4096px per side and 16 megapixels; oversized or empty scenes
reject rather than silently downscale. PNG uses the native dimensions callback
for the requested physical scale; SVG retains natural viewBox and scales the
physical width/height. PNG verifies its actual header, dimensions and absence
of scene text metadata. It preserves rendered text,
labels, frame names, shapes, connectors and normalized raster images as pixels;
the required native fonts must already be ready (no additional font fetch is
requested here). PNG contains no editable Excalidraw scene data. Fixed interior elbows already accepted by the native renderer are included; portable SVG retains the same visible lane within its qualified text/font scope. Editable re-import of the compatible fixed interior routes uses the separate bounded native document workflow.

**Selected objects** uses the actual explicit current native selection, retains
its bound labels and the owned contents of selected frames, and does not
implicitly include unrelated objects. A selected bound connector requires both
endpoints in the selection rather than silently dropping native bindings.
**Selected frame's owned contents** requires exactly one selected nonempty frame;
uses the native frame-export API at frame bounds with zero padding and no frame
name/outline. The native renderer clips/crops to frame bounds; this adapter
intentionally passes only the frame's owned content, excluding unrelated
overlapping objects (the broader native frame UI can include overlaps). For
selected/whole scenes, frame display/outline/name/clipping options use native
export preferences only; title visibility affects font qualification.

Textless portable SVG needs no font selection. To preserve visible SVG text,
bound labels and frame titles, explicitly choose the local TTF/OTF or exact pinned native WOFF2 font files
you are authorized to embed using **Optional: choose local TTF/OTF or exact pinned native WOFF2 fonts**.
The adapter admits the complete 230 exact native WOFF2 identity set plus up to four local TTF/OTF files (2 MiB each; 16 MiB total selected input), checks their
editable/installable document-embedding metadata and Unicode glyph coverage,
and checks every emitted native text line against the locally loaded face at
its actual native size, direction and glyph pixels. Only a matching selected face is embedded in the SVG; selected local fonts are not installed as app fonts. Selected files are read locally in memory at export, not uploaded, saved separately, included in scene storage or fetched from a URL. Select fonts only when their license
permits embedding in your document; embedding flags do not replace that
permission. Font selection is cleared when the presentation ends/disconnects.

For licensed native rendering and portable text export in a **new** drawing process,
use `npm start -- --dots-portable-indic` (Hindi and Telugu) or
`npm start -- --dots-portable-indic-v2` (Hindi, Telugu and Tamil).
Add `--dots-local-control` only when same-user local drawing commands are wanted.
Those explicit profiles bundle and verify original licensed Noto regular faces
before rendering; no OS font installation or remote font download is needed.
Select the exact licensed native Latin shard separately when Latin, spaces or
punctuation require it. Existing native and Tamil-bearing v1 documents are not
silently restyled in v2. Export still requires exact glyph and geometry match.
See [native Indic text profiles, usage and source provenance](docs/indic-native-text.md)
and the bundled [Noto SIL OFL 1.1 notices](public/fonts/indic/OFL.txt).


Native text elements, their actual content, anchors, transforms and rendered
frame titles remain intact. Missing/nonmatching/unsupported glyphs, restricted
embedding, native omission or truncation of a line/title, and unsupported font
formats reject rather than silently dropping text or substituting another face.
Exact native WOFF2 faces are supported through explicit content-hash verification, complete source notices, native range plus actual cmap coverage, and actual whole-line glyph matching. Representative Windows Chrome offline exports qualify Excalifont, Comic Shanns, Virgil, Cascadia, Nunito, Lilita One, the hidden typed Liberation Sans 1.05 ID9, and mixed Chinese/Japanese/Korean plus Latin using seven exact faces. All 209 Xiaolai shard identities have audited source SHA-256, rights and actual cmap metadata; no unsupported browser Brotli decoding or runtime font fetching. See [portable native font identities, licences and usage](docs/portable-native-fonts.md). The earlier local Arial/native Helvetica test remains valid. The selected native WOFF2 shards are not installed or automatically supplied. Only the explicit Indic profiles supply the bundled licensed Noto faces described above; missing shards, unavailable faces, unsupported glyphs and unmatched fonts reject. Some embedded multi-face documents paint their text after the SVG image first decodes; wait for font rendering to finish. Use PNG when an exact source font or a suitable viewer is unavailable.
Portable SVG retains vector geometry and reachable admitted PNG image data,
uses only local resource references and the exact generated local embedded-font
CSS, contains no editable scene metadata, and is limited to 16 MiB. Rounded-image export corrects the pinned native generated SVG clip attribute namespace and aligns the clip to its own native crop-mask origin; native radius and image geometry remain unchanged. If the exact clip/mask structure does not match, SVG is rejected instead of approximating the image. The pinned
native font inliner may fetch remote resources and is never invoked; no
automatic font download or remote fallback is introduced. This is not a
universal cross-browser font or pixel-fidelity promise. No claims of full
native SVG parity, editable scene embedding, arbitrary overlap-based frame
selection, remote files or clipboard transfer are made.

### Fixed interior elbow lanes and editable waypoint routes

For a compatible existing four-point bound elbow, `set_elbow_lane` fixes the
single interior segment in world coordinates. Example:

```json
{"type":"set_elbow_lane","id":"edge","axis":"vertical","coordinate":300}
```

For a vertical segment the coordinate is absolute **x**; for a horizontal
segment it is absolute **y**. Only the existing interior orientation is
permitted. The coordinate must remain inside the endpoint gap, preserving
nonzero exterior legs and the facing endpoint headings. Points and the native
fixed segment (index 2, the segment's end-point index) are derived internally;
no raw native objects or user-supplied native point arrays are accepted.
For multiple compatible interior legs, use the ordered lane route below.

Compatible endpoint movement, resizing and transforms keep the world-space
lane fixed; an incompatible new endpoint orientation, collapsed dogleg or
out-of-gap lane rejects the entire batch. A connector or containing-frame lock
is respected. Duplicate only with copied endpoints; the duplicate lane
translates along its fixed axis by the explicit copy offset, preserving the
original. `{"type":"release_elbow_lane","id":"edge"}` releases it back to the
automatic elbow route. Release before switching to a straight connector.
Whole-scene undo/redo and reconnect preserve accepted fixed segment state.

Native acknowledgment requires actual visible path geometry, both reciprocal
endpoint bindings and matching actual native fixed segments, not simply an
orthogonal-looking arrow. For a multi-waypoint route, replace its ordered
interior lane coordinates with `set_elbow_route`:

```json
{"type":"set_elbow_route","id":"edge","lanes":[{"axis":"vertical","coordinate":240},{"axis":"horizontal","coordinate":-80},{"axis":"vertical","coordinate":400}]}
```

Supply an odd count of up to 29 consecutive interior lanes (the existing 32-vertex path cap), each an absolute
integer x (vertical) or y (horizontal). Adjacent lanes alternate axes. The
first/last interior axis must fit the original dominant endpoint headings;
major-axis coordinates progress through the endpoint gap in order, keeping at
least five units from adjacent major lanes and bound endpoints. Multi-route
cross-axis legs must also remain at least five units; detours may extend beyond
endpoint centers within the drawing bounds. This derives actual native editable
waypoints and contiguous FixedSegment indices 2 through the last interior leg,
not raw scene data. Replacing the full list changes the selected route, including
individual waypoint positions and number of legs; a single lane uses the same
canonical single-lane geometry. `release_elbow_lane` releases every fixed leg
of the current route. Compatible endpoint edits preserve absolute lane
coordinates; copied endpoints translate their route together. Incompatible
changes, locks, reversed major-axis traversal or collapsed legs reject the
whole batch. Both travel axes and reverse direction are covered.

Standard native document export includes every actual fixed segment; bounded
editable re-import reconstructs the route, validates its native path and
binding geometry and displays the ordered lane coordinates and remapped
endpoints before confirmation. Native exported documents retain editable elbow
waypoints. The presentation browser still displays the authoritative typed
scene; arbitrary freehand dragging is not an alternate mutation authority.
Other native route forms (partial/non-contiguous fixed segments, special
endpoint legs, different endpoint headings, more than 29 fixed segments (32 route vertices, matching the existing path cap),
noncanonical geometry) remain held; no global obstacle routing or unrestricted
native editor parity is claimed.

### Native straight and elbow connectors

Existing `connect` calls without a routing choice still create straight
connectors. Add `"route":"elbow"` to create a true Excalidraw elbow arrow with
native fixed-point bindings. Use `{"type":"route_connector","id":"ab","route":"elbow"}`
to change the existing connector's routing; use `"straight"` to revert. Moving
either bound box keeps the chosen style and the same connector identity.
The adapter generates the initial orthogonal route using facing box boundaries
and the gap between them. Aligned endpoints may legitimately form a straight
segment even in elbow mode. Offset endpoints form a right-angle bend. This is
not global obstacle avoidance or arbitrary waypoint editing.

Actual native rendering checks the chosen arrow style, orthogonal segments and
both reciprocal endpoint bindings, including native fixed-point coordinates for
elbow arrows; accepted-but-unconfirmed rendering remains explicitly distinct.
See [native drawing coverage roadmap](docs/native-drawing-coverage.md) for the
rest of the approved staged capability inventory.

### Optional Windows/Linux same-user local command control

Start a **new, separate** presentation with `npm start -- --dots-local-control`.
This is opt-in; ordinary `--dots-drawing` is unchanged. No model, microphone,
STT, remote service, or new network listener is started. Start the presentation
in its loopback browser, then click **Enable local command control**. This
explicitly permits local programs running as the same OS user to submit
bounded drawing batches to this live, connected presentation. The app creates a
fresh Windows directory with an owner-only protected ACL, or a fresh Linux
owner-owned mode 0700 directory under a verified `/tmp` root with mode 0600
request/response files. If the platform-specific protections cannot be verified,
this mode fails closed. Other platforms are not currently supported.

The page displays the local command directory and an enrollment identity (not
a password or browser proof). Use the indicated directory, enrollment identity,
current displayed revision, and a unique request ID. Pipe one JSON request
through stdin to `node src/local-drawing-command.js <shown-directory>`. For
example, enter the pictured enrollment ID in this PowerShell command:

~~~powershell
'{"enrollmentId":"<shown-enrollment-id>","revision":0,"requestId":"draw1","operations":[{"type":"add_box","id":"a","label":"First","x":0,"y":0,"width":180,"height":80}]}' |
  node src/local-drawing-command.js '<shown-local-command-directory>'
~~~

On Linux, use the same request and shown directory with the shell:

~~~sh
printf '%s\n' '{"enrollmentId":"<shown-enrollment-id>","revision":0,"requestId":"draw1","operations":[{"type":"add_box","id":"a","label":"First","x":0,"y":0,"width":180,"height":80}]}' |
  node src/local-drawing-command.js '<shown-local-command-directory>'
~~~

A normal response is `{"ok":true,"revision":1,"rendered":true}`. The receipt
confirms the native renderer inspected the requested revision, including the
expected box positions/labels and arrow bindings. An accepted response with
`rendered:false` is not proof of rendering; inspect the current scene before
another dependent operation. Uncertain command completion is not a retry
instruction; inspect current state before retrying an unchanged request ID in
its current enrollment. The app processes one mailbox request at a time.

Disable local command control whenever it is not needed. Browser disconnect,
reset, return to staging, or new presentation revokes enrollment automatically.
The CLI never receives browser proof: the server itself checks its enrolled
browser connection, active presentation, revision, and original request
idempotency before applying the original validated reducer. No raw scene write,
arbitrary command execution, or remote access is supported. The same-user local
mailbox contains request/response records temporarily; successful commands
consume them and an empty task-owned directory is removed on normal close.
Interrupted or uncertain records are not recursively deleted.

## How It Works

```
  ┌──────────┐   audio    ┌──────────────┐   text   ┌──────────────┐
  │   mic    │──────────► │     STT      │────────► │  whiteboard  │
  │ (browser)│   24kHz    │ Moonshine /  │ chunks   │    agent     │
  └──────────┘            │ OpenAI WS    │          │ (OpenAI /    │
                          └──────────────┘          │  Codex /     │
                                                    │  Ollama)     │
                                                    └──────┬───────┘
                                                           │ tool calls
                                                           ▼
                                                  ┌────────────────┐
                                                  │   Excalidraw   │
                                                  │  scene (live)  │
                                                  └────────────────┘
```

- **Two modes** - "staging" lets you sketch seed content client-side; "live" hands the canvas over to the agent, biases OpenAI Realtime transcription toward staging text and labels, and starts streaming transcripts.
- **Local server, local network only** - the Express + WebSocket server binds to 127.0.0.1; nothing is exposed beyond your machine.
- **Persistent settings** - models, API keys, STT engine choices, and Agent instructions live in `~/.config/autopreso/settings.json` and survive restarts.
- **Warmup loop** - after you hit start the agent primes itself against your staging content and Agent instructions so the first sentence you say doesn't get a cold model.

## CLI Reference

| Command        | Description                                  |
| -------------- | -------------------------------------------- |
| `autopreso`    | Start the local server and open the browser. |
| `autopreso -h` | Show help.                                   |

### Flags

| Flag         | Description                                   |
| ------------ | --------------------------------------------- |
| `--no-open`  | Start the server without opening the browser. |
| `-h, --help` | Show help.                                    |

## Configuration

Settings persist at `~/.config/autopreso/settings.json` and are managed from the in-app status panel.
Agent instructions are saved automatically from staging, can be up to 100,000 characters, and take effect on the next Start Preso.
The live Session cost card estimates agent token costs and OpenAI Realtime audio costs for the current presentation, resetting on Start Preso or session reset.
OpenAI prices use the built-in May 2026 rate table; local providers show `$0.0000`, Codex shows token volume because it routes through your subscription, and unknown models show `n/a`.

### Defaults on first run

When no settings file exists, autopreso picks providers based on what it finds in your environment:

| You have...                                | Agent provider                 | Transcription              |
| ------------------------------------------ | ------------------------------ | -------------------------- |
| Nothing                                    | OpenAI `gpt-5.5` (needs a key) | Moonshine `medium` (macOS) |
| `OPENAI_API_KEY` in env                    | OpenAI `gpt-5.5`               | OpenAI Realtime            |
| Codex CLI signed in (`~/.codex/auth.json`) | Codex `gpt-5.5-fast`           | Moonshine `medium`         |
| Codex CLI signed in + `OPENAI_API_KEY`     | Codex `gpt-5.5-fast`           | OpenAI Realtime            |
| `OLLAMA_MODEL` set                         | Ollama (your model)            | Moonshine `medium`         |

Auto-detection precedence: **Codex CLI auth wins over `OLLAMA_MODEL` wins over `OPENAI_API_KEY`** for the agent. Transcription flips to OpenAI Realtime any time an OpenAI key is present, otherwise Moonshine. After first run, this auto-detection no longer applies - change providers from the in-app status panel.

### Environment variables

Provider variables only seed `settings.json` on first run. Once the file exists, they're ignored - edit the file or use the in-app panel. Log path variables are read on each process start.

| Variable               | Purpose                                               |
| ---------------------- | ----------------------------------------------------- |
| `PORT`                 | Port to listen on. Default: `3210`.                   |
| `OPENAI_API_KEY`       | Seeds the OpenAI key for both agent and Realtime STT. |
| `OPENAI_MODEL`         | Seeds the OpenAI agent model.                         |
| `OPENAI_BASE_URL`      | Seeds the OpenAI agent API base URL.                  |
| `CODEX_MODEL`          | Seeds the Codex model.                                |
| `OLLAMA_MODEL`         | Seeds the Ollama model.                               |
| `AUTOPRESO_CACHE_LOG`  | Cache usage log path. Default: `~/.config/autopreso/logs/cache.log`. |
| `AUTOPRESO_DEBUG_LOG`  | Agent debug log path. Default: `~/.config/autopreso/logs/debug.log`. |

Local Moonshine transcription ships as an optional native sidecar for `darwin-arm64` and `darwin-x64`. On other platforms, choose OpenAI Realtime in the STT panel.

## Credits

- [Excalidraw](https://github.com/excalidraw/excalidraw) - the whiteboard canvas, scene model, and rendering.
- [Moonshine](https://github.com/moonshine-ai/moonshine) the local speech-to-text model that makes the offline path possible.
- [Vercel AI SDK](https://github.com/vercel/ai) - tool-calling agent loop and provider abstraction.

## Development

```sh
npm install                       # install deps
npm run dev                       # run the CLI from source
npm run typecheck                 # tsc --noEmit
npm test                          # node --test
npm run build:moonshine-sidecars  # build the Python sidecar binaries
```
