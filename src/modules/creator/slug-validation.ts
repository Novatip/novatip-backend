import { CREATOR_SLUG_REGEX } from "../../utils/validation.js";
import { RESERVED_SLUGS } from "./reserved-slugs.js";

type SlugValidationError = Error & { statusCode: 400 };

function getSlugValidationError(slug: string): SlugValidationError | null {
  if (!CREATOR_SLUG_REGEX.test(slug)) {
    return Object.assign(
      new Error(
        "Slug must be 3–32 characters: lowercase letters, numbers, hyphens, underscores.",
      ),
      { statusCode: 400 as const },
    );
  }

  if (RESERVED_SLUGS.has(slug)) {
    return Object.assign(
      new Error(`"${slug}" is a reserved slug and can't be claimed.`),
      { statusCode: 400 as const },
    );
  }

  return null;
}

export function isValidSlug(slug: string): boolean {
  return getSlugValidationError(slug) === null;
}

export function assertValidSlug(slug: string): void {
  const error = getSlugValidationError(slug);
  if (error) throw error;
}
