# Watchman Design

## Index
- look: what the app should feel like
- style files: where styling lives
- values: colours, spacing and type
- components: what to reuse

## look
A calm desktop tool for long sessions: dense, readable and quiet, in light and dark. Motion only where it says something changed.

## style files
- `src/styles/index.css`: the shared variables and app styles
- `src/app/mobile/phone.css`: the phone layout
- `src/features/quick-composer/ui/QuickModelSelector.css`: the quick composer's model selector
- `src/features/sessions/ui/ModelPicker.css`: the model picker
- `src/features/sessions/ui/AstraWelcome.css`: a welcome screen
- `src/features/sessions/ui/OpusWelcome.css`: a welcome screen
- `src/features/voice/ui/blob/blob.css`: the voice blob

## values
Colours, spacing and type come from the CSS variables in `src/styles/index.css`. Write a new value there first, then use it. A value worked out while the app runs, such as a measured width, may stay inline. Existing raw colours are left until that code is next changed.

## components
Use what is in `src/shared/ui/`, and the app's own dropdown over a native one. A new shared component goes there, not in a feature.
