export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }

export function plural(rules: Intl.PluralRules, n: number, forms: PluralForms): string {
  return forms[rules.select(n)] ?? forms.other
}
