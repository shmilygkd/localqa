/// <reference types="@raycast/api">

/* 🚧 🚧 🚧
 * This file is auto-generated from the extension's manifest.
 * Do not modify manually. Instead, update the `package.json` file.
 * 🚧 🚧 🚧 */

/* eslint-disable @typescript-eslint/ban-types */

type ExtensionPreferences = {
  /** Server URL - LocalQA HTTP server URL */
  "serverUrl": string
}

/** Preferences accessible in all the extension's commands */
declare type Preferences = ExtensionPreferences

declare namespace Preferences {
  /** Preferences accessible in the `search-knowledge` command */
  export type SearchKnowledge = ExtensionPreferences & {}
  /** Preferences accessible in the `ask-question` command */
  export type AskQuestion = ExtensionPreferences & {}
  /** Preferences accessible in the `check-status` command */
  export type CheckStatus = ExtensionPreferences & {}
}

declare namespace Arguments {
  /** Arguments passed to the `search-knowledge` command */
  export type SearchKnowledge = {}
  /** Arguments passed to the `ask-question` command */
  export type AskQuestion = {
  /** Question */
  "question": string
}
  /** Arguments passed to the `check-status` command */
  export type CheckStatus = {}
}

