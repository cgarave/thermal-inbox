export type MessageStatus = 'queued' | 'printed';

export interface ReceiptMessage {
  id: string;
  name: string;
  message: string;
  createdAt: number;
  printedAt: number | null;
  status: MessageStatus;
}

export interface AgentStatus {
  online: boolean;
  paused: boolean;
  lastSeenAt: number | null;
}

export interface PublicConfig {
  recipientName: string;
  maxMessageLength: number;
  maxNameLength: number;
  columns: number;
  printerOnline: boolean;
  printerPaused: boolean;
  queueCount: number;
}
