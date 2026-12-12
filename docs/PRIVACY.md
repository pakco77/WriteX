# Privacy

WriteX is a desktop Obsidian plugin. The native Markdown note remains the editing source of truth. This document separates local plugin behavior, third-party Agent behavior, self-hosted Relay behavior, and optional Write Cloud behavior.

## Data kept locally

WriteX may store the following in Obsidian plugin data or the Vault:

- retained legacy Chat records and settings for recovery; the 1.0.0 studio has no text-generation or Chat commands;
- topics, publication counts, image provenance, per-note layouts, paragraph style keys, saved brand presets, and WeChat draft metadata;
- exported SVG cards, PNG files, silent MP4/WebM videos, imported images and installed theme packages;
- non-secret settings such as executable paths, selected sync route, and service URLs.

Relay Keys, optional image API keys, and anonymous Write Cloud device credentials use Obsidian SecretStorage and are not written to ordinary `data.json`.

The plugin uses stored configuration flags at startup. It requests credentials for the relevant service when you use it, not for rendering a note or exporting cards or videos.

## Local rendering and optional integrations

The layout studio, paragraph styles, share cards and text videos run on the device without a model. Exported files use the current Vault's attachment location and follow the Vault's own sync settings. Inserting a card adds a PNG reference to the source note. Editing a card changes the export, not the note.

Optional image generation sends your request and selected inputs to the configured provider. Optional template compilation can send template source to the selected Agent. Local CLI providers have their own permissions, session storage and account terms. These integrations are separate from local rendering.

## Network requests

Depending on user choices, WriteX may contact:

- the selected Agent provider through its local official runtime;
- remote image hosts for externally referenced images;
- fixed GitHub Release URLs for explicitly installed theme packages;
- a user-configured image API;
- a user-owned self-hosted Relay;
- the optional proprietary Write Cloud service.

WriteX has no client-side behavior telemetry.

## Self-hosted Relay

The self-hosted route sends confirmed article content and assets to the Relay chosen by the user. Relay credentials and Official Account secrets are controlled by that deployment. This route always consumes 0 WriteX credits.

## Write Cloud controlled test

Write Cloud is an optional proprietary hosted service. Starting the trial creates or restores an anonymous installation account. Before Official Account verification, the user explicitly submits the account name, AppID, and AppSecret; the service stores the secret encrypted at rest.

Before each draft sync, the plugin requests a quote without sending the title, body, or images. Only after final confirmation does it upload the confirmed article snapshot and required assets. The service stores account/installation/session identifiers, encrypted connection credentials, quote/job/credit records, cache metadata, and draft receipts needed to operate the test.

Write Cloud is an optional controlled test. Settings provide controls to revoke the current device and delete the connected Official Account credentials. Local use and the self-hosted Relay do not depend on joining this test.

## Publication boundary

The public repository must not contain Vault notes, installed-plugin data, SecretStorage values, Agent sessions, real credentials, production databases, deployment configuration, or private acceptance evidence. See [`PUBLIC_BOUNDARY.md`](PUBLIC_BOUNDARY.md).
