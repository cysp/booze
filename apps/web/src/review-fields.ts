export const producer = ["wineryName", "Producer / winery"] as const;
export const designation = ["designation", "Wine name / designation (optional)"] as const;
export const vintage = ["vintageYear", "Vintage year"] as const;
export const alcohol = ["alcoholPercent", "Alcohol (%)"] as const;
export const size = ["volumeMl", "Bottle size (ml)"] as const;
export const originFields = [
  ["brandName", "Label / brand"],
  ["appellation", "Appellation"],
  ["country", "Country"],
  ["region", "Region"],
  ["classification", "Classification"],
  ["wineType", "Style"],
  ["wineColor", "Colour"],
  ["addressQualification", "Producer address"],
] as const;
export const noteFields = [
  ["drinkFromYear", "Drink from"],
  ["drinkToYear", "Drink to"],
  ["description", "Description"],
  ["drinkingAdvice", "Drinking advice"],
  ["labelText", "Label text"],
  ["sourceUrl", "Source URL"],
  ["notes", "Wine notes and extraction disagreements"],
] as const;
export const physicalFields = [
  ["bottleNumber", "Bottle number"],
  ["barcode", "Barcode"],
  ["lotCode", "Lot code"],
  ["notes", "Bottle notes"],
] as const;
export const wineFields = [
  producer,
  designation,
  vintage,
  alcohol,
  ...originFields,
  ...noteFields,
] as const;
export const bottleFields = [size, ...physicalFields] as const;
