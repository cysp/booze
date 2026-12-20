import { defineTheme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";

export const boozeTheme = defineTheme({
  name: "booze",
  extends: neutralTheme,
  color: {
    accent: "#7c2742",
    contrast: "standard",
    neutralStyle: "warm",
  },
  typography: {
    body: { family: "Figtree Variable", fallbacks: "system-ui, sans-serif" },
  },
  tokens: {
    "--color-background-body": ["#F7F5F0", "#181619"],
    "--color-background-surface": ["#FFFEFB", "#252226"],
    "--color-background-card": ["#FFFEFB", "#252226"],
    "--color-background-popover": ["#FFFEFB", "#332F34"],
    "--color-text-primary": ["#282024", "#FBF5EE"],
    "--color-text-secondary": ["#504648", "#DED1CE"],
    "--color-accent": ["#7C2742", "#FFBAC7"],
    "--color-on-accent": ["#FFFFFF", "#471123"],
    "--color-neutral": ["#ECE7E2", "#433D42"],
    "--color-border": ["#DFD9D2", "#494348"],
    "--color-border-control": ["#938781", "#91858B"],
    "--color-border-emphasized": ["#938781", "#91858B"],
    "--color-background-gray": ["#EDEAE5", "#433D42"],
    "--color-text-gray": ["#494043", "#F1E9E4"],
    "--color-background-green": ["#DBEEE2", "#243F34"],
    "--color-text-green": ["#184C36", "#BAEDD1"],
    "--color-background-yellow": ["#F7E8C5", "#4D3C21"],
    "--color-text-yellow": ["#603F0C", "#FFE2A1"],
    "--color-background-red": ["#FAE0DC", "#512D30"],
    "--color-text-red": ["#77231D", "#FFCBC1"],
    "--color-error-muted": ["#FAE0DC", "#512D30"],
    "--color-on-error-muted": ["#77231D", "#FFCBC1"],
  },
  radius: {
    base: 4,
    multiplier: 1,
  },
});
