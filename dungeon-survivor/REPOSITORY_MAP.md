# Repository Map

## Structure
- `src/core/`, `src/game/`: コアロジック・ゲーム進行
- `src/render/`, `src/ui/`, `src/styles/`, `src/input/`, `src/audio/`, `src/assets/`: 描画・UI・入力・音声・アセット
- `specs/`: Living Spec（`parameters.md`, `formulas.md`, `decisions.md`, `invariants.md` 等）
- `scripts/`: 品質ゲート・Spec HTML ビルドスクリプト
- `docs/`: 補足ドキュメント

## Before Editing
1. 変更対象に最も近いテスト（`vitest` / `scripts/*.test.mjs`）と関連 `specs/` を先に読む。
2. 仕様・数値を変える場合は `specs/` 全体を旧値で横断検索して同期する。
3. Lint 抑制コメントの新規追加・複雑度ベースラインの引き上げは禁止。

## Verify Commands
- `npm run format && npm run check:ci && npm run verify`（Windows でグローバル `node` がない場合は Docker `node:24` 経由）
