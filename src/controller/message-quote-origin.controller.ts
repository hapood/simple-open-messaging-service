import {
  Controller,
  Query,
  Request,
  Sse,
  type MessageEvent,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { map, type Observable } from 'rxjs';
import { AccountThreadStateService } from '../account-thread-state/account-thread-state.service.js';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import { Raw } from '../common/raw.decorator.js';
import { withSseHeartbeat } from '../common/sse-heartbeat.js';
import { MessageThreadType } from '../database/enums.js';
import { QuoteOriginQueryDto } from '../dto/quote-origin.dto.js';
import { QuoteOriginEventsService } from '../message/quote-origin-events.service.js';

@ApiTags('message')
@Controller()
export class MessageQuoteOriginController {
  constructor(
    private readonly participants: AccountThreadStateService,
    private readonly events: QuoteOriginEventsService,
  ) {}

  @Raw()
  @ApiBearerAuth()
  @Sse('message/quote-origin')
  @ApiOperation({
    summary: 'Watch one remote reference before local sequence assignment',
  })
  async quoteOrigin(
    @Request() req: { user: { userId: number } },
    @Query() { threadId, namespaceId, originSeq }: QuoteOriginQueryDto,
  ): Promise<Observable<MessageEvent>> {
    const { userId } = req.user;
    const authorized = async () => {
      const viewer = await this.participants.findActiveParticipantWithThread(
        userId,
        threadId,
      );
      return (
        viewer !== null &&
        !(viewer.thread.type === MessageThreadType.P2P && viewer.blocked)
      );
    };
    if (!(await authorized())) {
      throw new BusinessException(
        BusinessCode.THREAD_NOT_FOUND,
        `no thread [${threadId}]`,
      );
    }
    return this.events
      .observe({ threadId, namespaceId, originSeq }, authorized)
      .pipe(
        map((data): MessageEvent => ({ type: 'quote-origin', data })),
        withSseHeartbeat(),
      );
  }
}
