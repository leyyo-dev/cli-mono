/** Words written in kebab-case, as the naming checks derive a name's right form. */
export interface KebabCase {
  /** Words to kebab-case: `OrderCreated` → `order-created`, `Orders_Bad` → `orders-bad`. */
  of(text: string): string;
}

class KebabCaseImpl implements KebabCase {
  of(text: string): string {
    return text
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
      .replace(/[\s_]+/g, '-')
      .toLowerCase()
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
  }
}

/** Words written in kebab-case. */
export const kebabCase: KebabCase = new KebabCaseImpl();
