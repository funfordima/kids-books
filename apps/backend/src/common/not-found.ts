import { NotFoundException } from "@nestjs/common";

/** One body for unknown and foreign ids, so responses reveal nothing. */
export const createResourceNotFoundError = (): NotFoundException =>
  new NotFoundException("Resource not found.");
