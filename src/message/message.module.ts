import { Module } from '@nestjs/common';
import { QuoteOriginEventsService } from './quote-origin-events.service.js';
import { PushModule } from '../push/push.module.js';
import { MediaProgressService } from './media-progress.service.js';
import { HistoryIntervalEventsService } from './history-interval-events.service.js';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { GatewayModule } from '../gateway/gateway.module.js';
import { DurableTaskModule } from '../durable-task/durable-task.module.js';
import { ThreadFeedService } from './thread-feed.service.js';
import { MessageService } from './message.service.js';
import { LinkPreviewModule } from '../link-preview/link-preview.module.js';
import { MessageVisibilityService } from './message-visibility.service.js';
import { DeletedMessageService } from './deleted-message.service.js';
import { MessageReportService } from './message-report.service.js';
import { ThreadHistoryService } from './thread-history.service.js';
import { ThreadPreviewModule } from './thread-preview.module.js';
import { ThreadReadPositionService } from './thread-read-position.service.js';
import { ContactCardProfileService } from './contact-card/contact-card-profile.service.js';

@Module({
  // LinkPreviewModule: MessageService inlines a LINK card's og:image (digest → base64) on the wire.
  providers: [
    ThreadFeedService,
    MessageService,
    MediaProgressService,
    HistoryIntervalEventsService,
    QuoteOriginEventsService,
    MessageVisibilityService,
    DeletedMessageService,
    MessageReportService,
    ThreadHistoryService,
    ThreadReadPositionService,
    ContactCardProfileService,
  ],
  imports: [
    PushModule,
    EventEmitterModule,
    LinkPreviewModule,
    DurableTaskModule,
    ThreadPreviewModule,
    GatewayModule,
  ],
  exports: [
    ThreadFeedService,
    MessageService,
    MediaProgressService,
    HistoryIntervalEventsService,
    QuoteOriginEventsService,
    MessageVisibilityService,
    DeletedMessageService,
    MessageReportService,
    ThreadHistoryService,
    ThreadReadPositionService,
    ContactCardProfileService,
  ],
})
export class MessageModule {}
