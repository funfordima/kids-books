import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Req,
  UseGuards
} from "@nestjs/common";
import type {
  BookDetail,
  LibraryBook,
  SubmittedBook
} from "@kids-books/shared";
import type {
  AuthenticatedParentContext,
  AuthenticatedRequest
} from "../auth/authenticated-parent";
import { AuthenticatedParentGuard } from "../auth/authenticated-parent.guard";
import { BillingService } from "../billing/billing.service";
import type { BooksModuleStatus } from "./books.interfaces";
import { BooksService } from "./books.service";

const requireParent = (
  request: AuthenticatedRequest
): AuthenticatedParentContext => {
  if (!request.parent) {
    throw new Error("Authenticated parent context missing after guard.");
  }

  return request.parent;
};

@Controller("books")
export class BooksController {
  public constructor(
    @Inject(BooksService) private readonly booksService: BooksService,
    @Inject(BillingService) private readonly billingService: BillingService
  ) {}

  @Get("status")
  public getStatus(): BooksModuleStatus {
    return this.booksService.getStatus();
  }

  @UseGuards(AuthenticatedParentGuard)
  @Get()
  public async listBooks(
    @Req() request: AuthenticatedRequest
  ): Promise<LibraryBook[]> {
    const parent = requireParent(request);
    await this.billingService.assertCanGenerate(parent);

    return this.booksService.listBooks(parent);
  }

  @UseGuards(AuthenticatedParentGuard)
  @Get(":bookId")
  public async getBook(
    @Req() request: AuthenticatedRequest,
    @Param("bookId") bookId: string
  ): Promise<BookDetail> {
    const parent = requireParent(request);
    // Ownership first: a book that is not the caller's is always a 404.
    const book = await this.booksService.getBook(parent, bookId);
    await this.billingService.assertCanGenerate(parent);

    return book;
  }

  @UseGuards(AuthenticatedParentGuard)
  @Post()
  public async createBook(
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown
  ): Promise<SubmittedBook> {
    const parent = requireParent(request);
    await this.billingService.assertCanGenerate(parent);

    return this.booksService.createBook(parent, body);
  }
}
