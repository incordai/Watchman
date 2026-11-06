# Watchman Conventions

## Index
- code: how code is written here
- comments: what a comment must say
- names: words to use and avoid
- portability: what must work everywhere

## code
TypeScript and React in `src/`, Rust in `src-tauri/`. Keep a feature's UI, model and tests together. A provider's protocol stays pure and tested. No `#[allow]`, `eslint-disable` or `ts-ignore`: fix the cause. Use npm, not yarn or pnpm. Use the app's own dropdown.

## comments
Every function and block says in plain words what it does and why, and what was wrong with the old one when replacing it. Name who calls it and any sibling doing the same job by another route. Memory keeps these comments and no code, so they are the record.

## names
No third-party product names in code where a neutral name works. No hard-coded folders, users or addresses.

## portability
The same code on Windows, macOS and Linux, with no system-only path. Use forward-slash handling that works on all three, and test the case where a tool is missing.
