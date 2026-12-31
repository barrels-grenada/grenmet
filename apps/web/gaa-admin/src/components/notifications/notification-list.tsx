"use client";

import type { NotificationPublic } from "@barrelsgd/api-client";
import {
  notificationsGetNotificationsQueryKey,
  notificationsGetUnreadCountQueryKey,
  useNotificationsGetNotifications,
  useNotificationsMarkAllNotificationsRead,
  useNotificationsMarkNotificationRead,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { cn } from "@barrelsgd/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { CheckCheck } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { toast } from "sonner";
import { reportError } from "@/lib/report-error";

/** Refresh the badge and every inbox page after a read-state change. */
export function useRefreshNotifications() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: notificationsGetUnreadCountQueryKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: notificationsGetNotificationsQueryKey().slice(0, 1),
      }),
    ]);
}

function NotificationRow({
  notification,
  onOpen,
}: {
  readonly notification: NotificationPublic;
  readonly onOpen: (notification: NotificationPublic) => void;
}) {
  const unread = !notification.read_at;
  const content = (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className={cn("text-sm", unread && "font-medium")}>
        {notification.urgent ? (
          <span className="bg-destructive/10 text-destructive mr-2 rounded px-1.5 py-0.5 text-xs font-normal">
            Urgent
          </span>
        ) : null}
        {notification.urgent ? <span className="sr-only">: </span> : null}
        {notification.title}
        {(notification.repeat_count ?? 1) > 1 ? (
          <>
            <span
              aria-hidden
              className="bg-muted text-muted-foreground ml-2 rounded px-1.5 py-0.5 text-xs font-normal"
            >
              ×{notification.repeat_count}
            </span>
            <span className="sr-only">
              , repeated {notification.repeat_count} times
            </span>
          </>
        ) : null}
      </span>
      {notification.body ? (
        <span className="text-muted-foreground text-sm">
          {notification.body}
        </span>
      ) : null}
      <span className="text-muted-foreground text-xs">
        {formatDistanceToNow(new Date(notification.created_at), {
          addSuffix: true,
        })}
      </span>
    </div>
  );
  const className = cn(
    "hover:bg-muted flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left",
    unread && "bg-muted/50"
  );
  const dot = (
    <span
      aria-hidden
      className={cn(
        "mt-1.5 size-2 shrink-0 rounded-full",
        unread ? "bg-primary" : "bg-transparent"
      )}
    />
  );
  return (
    <li>
      {notification.link_path ? (
        <Link
          className={className}
          href={notification.link_path as Route}
          onClick={() => onOpen(notification)}
        >
          {dot}
          {content}
        </Link>
      ) : (
        <button
          className={className}
          onClick={() => onOpen(notification)}
          type="button"
        >
          {dot}
          {content}
        </button>
      )}
    </li>
  );
}

export function NotificationList({
  size = 20,
  unreadOnly = false,
  onNavigate,
}: {
  readonly size?: number;
  readonly unreadOnly?: boolean;
  readonly onNavigate?: () => void;
}) {
  const query = useNotificationsGetNotifications({
    query: { size, unread: unreadOnly },
  });
  const markRead = useNotificationsMarkNotificationRead();
  const markAll = useNotificationsMarkAllNotificationsRead();
  const refresh = useRefreshNotifications();
  const items = query.data?.data ?? [];

  async function open(notification: NotificationPublic) {
    onNavigate?.();
    if (!notification.read_at) {
      try {
        await markRead.mutateAsync({
          path: { notification_id: notification.id },
        });
      } catch (error) {
        // No message: the page behind it opens, and the list still shows it unread.
        reportError(error, "notification-read");
        return;
      }
      await refresh();
    }
  }

  async function readAll() {
    try {
      await markAll.mutateAsync(undefined);
    } catch (error) {
      reportError(error, "notification-read-all");
      toast.error("The notifications could not be marked as read. Try again.");
      return;
    }
    await refresh();
  }

  if (query.isLoading) {
    return <p className="text-muted-foreground p-3 text-sm">Loading…</p>;
  }
  if (query.isError) {
    return (
      <p className="text-destructive p-3 text-sm">
        Notifications could not be loaded.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-muted-foreground text-sm">
          {query.data?.count ?? 0} {unreadOnly ? "unread" : "total"}
        </span>
        <Button
          disabled={markAll.isPending || items.every((item) => item.read_at)}
          onClick={readAll}
          size="sm"
          type="button"
          variant="ghost"
        >
          <CheckCheck data-icon="inline-start" />
          Mark all read
        </Button>
      </div>
      {items.length === 0 ? (
        <p className="text-muted-foreground p-3 text-sm">
          You're all caught up.
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item) => (
            <NotificationRow key={item.id} notification={item} onOpen={open} />
          ))}
        </ul>
      )}
    </div>
  );
}
