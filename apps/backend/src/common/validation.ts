import { BadRequestException } from "@nestjs/common";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Guards UUID columns: any other value would be a database error. */
export const isUuid = (value: string): boolean => uuidPattern.test(value);

export function validateNonEmptyIdentifier(
  value: string,
  fieldName: string
): string {
  if (value.trim().length === 0) {
    throw new BadRequestException(`${fieldName} must not be empty.`);
  }

  return value;
}
