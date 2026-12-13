# Translate DHCP Monitor

Locale packs live in `public/locales/`. The default UI pack is `en-US.json`. Polish is `pl-PL.json` and German is `de-DE.json`. A missing runtime string falls back to English. CI requires every shipped pack to have the same keys and placeholders.

1. Copy the English JSON to a file named with your supported BCP 47 locale code. Set `languageName` to the name used by speakers of that language. The language selector will discover the pack without a JavaScript change.
2. Translate the values while keeping the keys and named placeholders such as `{value}`. Use the plural categories for the locale as reported by `new Intl.PluralRules(locale).resolvedOptions().pluralCategories`. Provide the required `other` value.
3. Retain DHCP wire event names and identifiers where translating them would obscure log search. Dates and numbers use browser Intl formatting. Use a single value without title punctuation for interface labels.
4. Run `npm run check`. In the demo, switch the language and check date inputs, narrow layouts, accessibility labels, keyboard navigation, validation and error messages. Review long strings in both themes.

The management CLI and public documentation use English. Localization covers the web interface. DHCP input values, raw messages and administrator annotations retain their source language.
