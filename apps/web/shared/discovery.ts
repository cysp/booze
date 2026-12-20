// Discovery only. Never fold IDs, sort keys, saved facts or match decisions.
export function baseLetters(value: string): string {
  let result = "";
  for (const letter of value) {
    if (/[\u0300-\u036F]/u.test(letter)) continue;
    result += /\p{Letter}/u.test(letter)
      ? letter
          .normalize("NFD")
          .replaceAll(/[\u0300-\u036F]/gu, "")
          .normalize("NFC")
          .toLowerCase()
          .replace("ς", "σ")
      : letter;
  }
  return result;
}
