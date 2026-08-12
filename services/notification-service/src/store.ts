export interface NotificationRecord {
  id: number;
  userId: string;
  channel: "email";
  message: string;
  sentAt: string;
}

// Simple in-memory log of sent notifications, kept for demo/inspection via
// GET /notifications. Swap for a real table (e.g. Prisma + its own
// database) if you need this to survive restarts in production.
const notifications: NotificationRecord[] = [];
let nextId = 1;

export function recordNotification(entry: Omit<NotificationRecord, "id">): NotificationRecord {
  const record: NotificationRecord = { id: nextId++, ...entry };
  notifications.push(record);
  return record;
}

export function listNotifications(): NotificationRecord[] {
  return notifications;
}
