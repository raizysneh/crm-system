"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  Send, MessageSquare, Search, Smile, Pencil, Trash2,
  Pin, Users, X, Check, Plus, Reply, SearchIcon, Mic,
  StopCircle, Play, Pause, Settings, UserMinus, UserPlus, Film, Bell, BellOff,
  Paperclip, FileText, Download,
} from "lucide-react";
import Header from "@/components/layout/Header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase, authHeader } from "@/lib/supabase/client";
import { ChatConversation, ChatMessage, User } from "@/types";
import { useAuthStore } from "@/store/authStore";
import { useChatStore } from "@/store/chatStore";
import { toast } from "sonner";
import { userMessage } from "@/lib/errorText";
import { formatTime, cn } from "@/lib/utils";

const QUICK_EMOJIS = ["👍","❤️","😂","😮","😢","🙏","🔥","💯","✅","🎉"];
const ALL_EMOJIS = [
  "😀","😊","😂","🤣","😍","🥰","😎","🤔","😢","😡","🤩","🥳",
  "❤️","🧡","💛","💚","💙","💜","🖤","🤍","💔","❣️","💕","💯",
  "👍","👎","👏","🙌","🤝","🙏","💪","✌️","🤞","👋","🤜","🤛",
  "🔥","⭐","✅","❌","📌","💡","🚀","🎯","🎉","🎊","🎁","🏆",
  "😴","🤧","🥺","😤","🤭","🫡","🫂","💬","📝","📅","⏰","🔔",
];

// Aggregate reactions: { emoji: [userId, ...] }
function aggregateReactions(rawReactions: any[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of rawReactions) {
    if (!out[r.emoji]) out[r.emoji] = [];
    out[r.emoji].push(r.user_id);
  }
  return out;
}

export default function ChatPage() {
  const { user } = useAuthStore();
  const router = useRouter();
  const { unreadByConv, refresh: refreshUnread, clearConv: clearConvUnread, setActiveConversationId, pendingOpenConversationId, setPendingOpenConversationId } = useChatStore();
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [activeConv, setActiveConv]       = useState<ChatConversation | null>(null);
  const [messages, setMessages]           = useState<ChatMessage[]>([]);
  const [rawReactions, setRawReactions]   = useState<any[]>([]); // DB rows
  const [newMessage, setNewMessage]       = useState("");
  const [sending, setSending]             = useState(false);
  const [users, setUsers]                 = useState<User[]>([]);
  const [convSearch, setConvSearch]       = useState("");
  const [msgSearch, setMsgSearch]         = useState("");
  const [showMsgSearch, setShowMsgSearch] = useState(false);

  // UI modals
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showGifPicker, setShowGifPicker]     = useState(false);
  const [gifSearch, setGifSearch]             = useState("");
  const [gifResults, setGifResults]           = useState<any[]>([]);
  const [gifLoading, setGifLoading]           = useState(false);
  const [gifTab, setGifTab]                   = useState<"search" | "saved">("search");
  const [savedGifs, setSavedGifs]             = useState<string[]>([]);
  const [savedGifsLoading, setSavedGifsLoading] = useState(false);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission>("default");
  const [showNewChat, setShowNewChat]         = useState(false);
  const [showNewGroup, setShowNewGroup]       = useState(false);
  const [showGroupSettings, setShowGroupSettings] = useState(false);
  const [groupName, setGroupName]             = useState("");
  const [groupMembers, setGroupMembers]       = useState<string[]>([]);

  // Message actions
  const [editingId, setEditingId]     = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editedIds, setEditedIds]     = useState<Set<string>>(new Set());
  const [pinnedMessages, setPinnedMessages] = useState<Set<string>>(new Set());
  const [showReactionFor, setShowReactionFor] = useState<string | null>(null);
  const [replyTo, setReplyTo]         = useState<ChatMessage | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const dragCounterRef = useRef(0);
  const [pendingAttachment, setPendingAttachment] = useState<{ file: File; previewUrl: string } | null>(null);

  // Voice recording
  const [recording, setRecording]         = useState(false);
  const [recordSecs, setRecordSecs]       = useState(0);
  const [playingVoice, setPlayingVoice]   = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef   = useRef<Blob[]>([]);
  const recordTimerRef   = useRef<any>(null);
  const audioRefs        = useRef<Record<string, HTMLAudioElement>>({});

  // Read receipts: { messageId: [userId, ...] }
  const [readReceipts, setReadReceipts] = useState<Record<string, string[]>>({});

  // Typing
  const [typingUsers, setTypingUsers]     = useState<string[]>([]);
  const typingTimeoutRef  = useRef<any>(null);
  const presenceChannelRef = useRef<any>(null);

  const messagesEndRef  = useRef<HTMLDivElement>(null);
  const textareaRef     = useRef<HTMLTextAreaElement>(null);
  const msgSearchRef    = useRef<HTMLInputElement>(null);
  const gifFileRef      = useRef<HTMLInputElement>(null);
  const fileAttachRef   = useRef<HTMLInputElement>(null);
  const usersRef        = useRef<User[]>([]);
  const activeConvRef   = useRef<ChatConversation | null>(null);
  const pollRef         = useRef<any>(null);
  const lastMsgTsRef    = useRef<string>("");

  useEffect(() => {
    if (!user) return;
    if (user.role === "client") { router.push("/portal"); return; }
    loadConversations(); loadUsers();
  }, [user]);

  useEffect(() => {
    activeConvRef.current = activeConv;
    setActiveConversationId(activeConv?.id ?? null);
    if (activeConv) { loadMessages(activeConv.id); setupPresence(activeConv.id); }
    return () => { if (presenceChannelRef.current) supabase.removeChannel(presenceChannelRef.current); };
  }, [activeConv?.id]);

  // Leaving the chat page entirely — the global store should stop treating any
  // conversation as "currently open" so its messages start popping up again.
  useEffect(() => () => setActiveConversationId(null), []);

  // Clicking "פתח" on a popup toast (fired from anywhere in the app) sets this;
  // once conversations are loaded, jump straight to that conversation.
  useEffect(() => {
    if (!pendingOpenConversationId || conversations.length === 0) return;
    const target = conversations.find(c => c.id === pendingOpenConversationId);
    if (target) { setActiveConv(target); setPendingOpenConversationId(null); }
  }, [pendingOpenConversationId, conversations]);

  // Polling fallback — fetch new messages every 3s (covers WebSocket failures)
  useEffect(() => {
    if (pollRef.current) clearInterval(pollRef.current);
    if (!activeConv || !user) return;

    pollRef.current = setInterval(async () => {
      if (!activeConvRef.current) return;
      const since = lastMsgTsRef.current;
      if (!since) return;

      const { data } = await supabase
        .from("chat_messages")
        .select("*, sender:users(id, full_name, avatar_url)")
        .eq("conversation_id", activeConvRef.current.id)
        .gt("created_at", since)
        .order("created_at");

      if (!data?.length) return;
      setMessages(prev => {
        const existingIds = new Set(prev.map(m => m.id));
        const newMsgs = data.filter((m: any) => !existingIds.has(m.id));
        if (!newMsgs.length) return prev;
        // Trigger desktop notification for new messages from others
        newMsgs.forEach((m: any) => {
          if (m.sender_id !== user.id && "Notification" in window && Notification.permission === "granted") {
            const body = m.content?.startsWith("__IMG__") ? "📎 תמונה/GIF"
              : m.message_type === "voice" ? "🎤 הודעה קולית"
              : m.message_type === "file" ? `📎 ${m.content}` : m.content;
            new Notification(m.sender?.full_name || "הודעה חדשה", { body, icon: "/favicon.ico", tag: m.conversation_id });
          }
        });
        return [...prev, ...newMsgs];
      });
      lastMsgTsRef.current = data[data.length - 1].created_at;
    }, 3000);

    return () => clearInterval(pollRef.current);
  }, [activeConv?.id, user]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    const handler = () => { setShowReactionFor(null); setShowEmojiPicker(false); setShowGifPicker(false); };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, []);

  // Request desktop notification permission on mount + track status
  useEffect(() => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    setNotifPermission(Notification.permission);
    if (Notification.permission === "default") {
      Notification.requestPermission().then(p => setNotifPermission(p));
    }
  }, []);

  // Popup toasts/desktop notifications for messages in other conversations are now
  // handled globally by useChatStore.ensureSubscribed (see src/store/chatStore.ts),
  // which is mounted from the Sidebar and active on every page — not just here.

  // Realtime messages + reactions
  useEffect(() => {
    if (!activeConv) return;
    const channel = supabase
      .channel(`chat-msgs:${activeConv.id}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "chat_messages", filter: `conversation_id=eq.${activeConv.id}` },
        (payload) => {
          // Build message immediately from payload — no extra DB round-trip
          const senderFromList = usersRef.current.find(u => u.id === payload.new.sender_id);
          const senderFallback = payload.new.sender_id === user?.id
            ? { id: user.id, full_name: user.full_name, avatar_url: (user as any).avatar_url ?? null }
            : null;
          const msg = { ...payload.new, sender: senderFromList || senderFallback } as unknown as ChatMessage;
          setMessages(prev => prev.some(m => m.id === msg.id) ? prev : [...prev, msg]);

          // Desktop notification for messages from others (any tab state)
          if (msg.sender_id !== user?.id) {
            if ("Notification" in window && Notification.permission === "granted") {
              const content = (msg as any).message_type === "voice"
                ? "🎤 הודעה קולית"
                : (msg as any).message_type === "file" ? `📎 ${msg.content}`
                : (msg.content?.startsWith("__IMG__") ? "📎 תמונה/GIF" : msg.content);
              new Notification((senderFromList?.full_name || senderFallback?.full_name || "הודעה חדשה"), {
                body: content,
                icon: "/favicon.ico",
                tag: msg.conversation_id,
              });
            }
          }
        })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "chat_messages", filter: `conversation_id=eq.${activeConv.id}` },
        (payload) => {
          setMessages(prev => prev.map(m => m.id === payload.new.id ? { ...m, ...payload.new } : m));
          if (payload.new.is_edited) setEditedIds(prev => new Set([...prev, payload.new.id]));
          setPinnedMessages(prev => {
            const next = new Set(prev);
            if (payload.new.is_pinned) next.add(payload.new.id); else next.delete(payload.new.id);
            return next;
          });
        })
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "chat_messages", filter: `conversation_id=eq.${activeConv.id}` },
        (payload) => setMessages(prev => prev.filter(m => m.id !== payload.old.id)))
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "chat_reactions" }, loadReactions)
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "chat_reactions" }, loadReactions)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "chat_message_reads" },
        (payload) => {
          setReadReceipts(prev => {
            const mid = payload.new.message_id;
            const uid = payload.new.user_id;
            const existing = prev[mid] || [];
            if (existing.includes(uid)) return prev;
            return { ...prev, [mid]: [...existing, uid] };
          });
        })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [activeConv?.id]);

  const setupPresence = (convId: string) => {
    if (presenceChannelRef.current) supabase.removeChannel(presenceChannelRef.current);
    const ch = supabase.channel(`typing:${convId}`, { config: { presence: { key: user?.id } } })
      .on("presence", { event: "sync" }, () => {
        const state = ch.presenceState();
        const typers = Object.values(state).flat()
          .filter((p: any) => p.typing && p.user_id !== user?.id)
          .map((p: any) => p.name as string);
        setTypingUsers(typers);
      })
      .subscribe();
    presenceChannelRef.current = ch;
  };

  const broadcastTyping = useCallback(() => {
    if (!presenceChannelRef.current || !user) return;
    presenceChannelRef.current.track({ typing: true, user_id: user.id, name: user.full_name });
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      presenceChannelRef.current?.track({ typing: false, user_id: user.id, name: user.full_name });
    }, 2000);
  }, [user]);

  const loadConversations = async () => {
    if (!user) return;
    refreshUnread(user.id);

    if (user.role === "admin") {
      // Admin sees all conversations
      const { data } = await supabase
        .from("chat_conversations")
        .select("*, participants:chat_participants(user:users(id, full_name, avatar_url))")
        .order("updated_at", { ascending: false });
      setConversations(data || []);
    } else {
      // Employee sees only conversations they participate in
      const { data: myConvs } = await supabase
        .from("chat_participants")
        .select("conversation_id")
        .eq("user_id", user.id);

      const ids = (myConvs || []).map(r => r.conversation_id);
      if (ids.length === 0) { setConversations([]); return; }

      const { data } = await supabase
        .from("chat_conversations")
        .select("*, participants:chat_participants(user:users(id, full_name, avatar_url))")
        .in("id", ids)
        .order("updated_at", { ascending: false });
      setConversations(data || []);
    }
  };

  const loadMessages = async (convId: string) => {
    const { data } = await supabase
      .from("chat_messages")
      .select("*, sender:users(id, full_name, avatar_url)")
      .eq("conversation_id", convId)
      .order("created_at");
    setMessages(data || []);
    // Set last timestamp for polling
    if (data?.length) lastMsgTsRef.current = data[data.length - 1].created_at;
    else lastMsgTsRef.current = new Date().toISOString();
    const pinned = new Set<string>();
    (data || []).forEach((m: any) => { if (m.is_pinned) pinned.add(m.id); });
    setPinnedMessages(pinned);
    const edited = new Set<string>();
    // Mark messages as read + load read receipts
    if (data?.length && user) {
      clearConvUnread(convId);
      authHeader().then(h => fetch("/api/chat-reads", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...h },
        body: JSON.stringify({ conversation_id: convId }),
      })).catch(() => {});
      const ids = data.map((m: any) => m.id).join(",");
      authHeader().then(h => fetch(`/api/chat-reads?ids=${ids}`, { headers: h }))
        .then(r => r.json())
        .then(j => {
          const map: Record<string, string[]> = {};
          (j.data || []).forEach((r: any) => {
            if (!map[r.message_id]) map[r.message_id] = [];
            map[r.message_id].push(r.user_id);
          });
          setReadReceipts(map);
        }).catch(() => {});
    }
    (data || []).forEach((m: any) => { if (m.is_edited) edited.add(m.id); });
    setEditedIds(edited);
    // Load reactions for these messages
    if (data?.length) {
      const ids = data.map((m: any) => m.id);
      const { data: rxns } = await supabase.from("chat_reactions").select("*").in("message_id", ids);
      setRawReactions(rxns || []);
    }
  };

  const loadReactions = async () => {
    if (!activeConv || messages.length === 0) return;
    const ids = messages.map(m => m.id);
    const { data } = await supabase.from("chat_reactions").select("*").in("message_id", ids);
    setRawReactions(data || []);
  };

  const loadUsers = async () => {
    // Clients don't have chat access at all — never offer them as a new-chat/group target.
    const { data } = await supabase.from("users").select("*").neq("id", user?.id).neq("role", "client").eq("status", "active");
    const list = (data || []) as User[];
    setUsers(list);
    usersRef.current = list;
  };

  const loadSavedGifs = async () => {
    if (!user) return;
    setSavedGifsLoading(true);
    const { data } = await supabase.storage
      .from("attachments")
      .list(`gifs/${user.id}`, { limit: 50, sortBy: { column: "name", order: "desc" } });
    const urls = (data || [])
      .filter(f => f.name && !f.name.startsWith("."))
      .map(f => supabase.storage.from("attachments").getPublicUrl(`gifs/${user.id}/${f.name}`).data.publicUrl);
    setSavedGifs(urls);
    setSavedGifsLoading(false);
  };

  const searchGifs = async (q: string) => {
    if (!q.trim()) { setGifResults([]); return; }
    setGifLoading(true);
    try {
      const res = await fetch(`https://tenor.googleapis.com/v2/search?q=${encodeURIComponent(q)}&key=LIVDSRZULELA&limit=16&media_filter=gif`);
      const json = await res.json();
      setGifResults(json.results || []);
    } catch { setGifResults([]); }
    finally { setGifLoading(false); }
  };

  const handleSendGif = async (gifUrl: string) => {
    if (!activeConv || !user) return;
    setShowGifPicker(false);
    setGifSearch("");
    setGifResults([]);
    const res = await fetch("/api/chat-messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await authHeader()) },
      body: JSON.stringify({ conversation_id: activeConv.id, content: gifUrl, message_type: "gif" }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "שגיאה בשליחת GIF");
    if (json.id) setMessages(prev => prev.some(m => m.id === json.id) ? prev : [...prev, json]);
  };

  const handleGifFileUpload = async (file: File) => {
    if (!activeConv || !user) return;
    if (file.size > 10 * 1024 * 1024) { toast.error("הקובץ גדול מדי (מקסימום 10MB)"); return; }
    const toastId = toast.loading("מעלה GIF...");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("bucket", "attachments");
      form.append("path", `gifs/${user.id}/${Date.now()}_${file.name.replace(/[^\w.\-]/g, "_")}`);

      const res = await fetch("/api/upload", { method: "POST", body: form, headers: await authHeader() });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "שגיאה בהעלאה");

      setSavedGifs(prev => [json.url, ...prev]);
      await handleSendGif(json.url);
      toast.success("GIF נשלח ונשמר! 🎉", { id: toastId });
    } catch (err: any) {
      toast.error(userMessage(err), { id: toastId });
    }
    if (gifFileRef.current) gifFileRef.current.value = "";
  };

  const handleFileAttach = async (file: File) => {
    if (!activeConv || !user) return;
    if (file.size > 20 * 1024 * 1024) { toast.error("הקובץ גדול מדי (מקסימום 20MB)"); return; }
    const toastId = toast.loading("מעלה קובץ...");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("bucket", "attachments");
      form.append("path", `files/${activeConv.id}/${Date.now()}_${file.name.replace(/[^\w.\-]/g, "_")}`);

      const res = await fetch("/api/upload", { method: "POST", body: form, headers: await authHeader() });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "שגיאה בהעלאה");

      const replyToId = replyTo?.id || null;
      setReplyTo(null);

      // Images/audio get rendered inline (like GIFs/voice messages) instead of a generic download card.
      const isImage = file.type.startsWith("image/");
      const isAudio = file.type.startsWith("audio/");
      const payload: any = { conversation_id: activeConv.id, reply_to: replyToId };
      if (isImage)      Object.assign(payload, { content: json.url, message_type: "image" });
      else if (isAudio) Object.assign(payload, { content: json.url, message_type: "voice" });
      else              Object.assign(payload, { content: file.name, message_type: "file", file_url: json.url });

      const sendRes = await fetch("/api/chat-messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeader()) },
        body: JSON.stringify(payload),
      });
      const inserted = await sendRes.json();
      if (!sendRes.ok || !inserted?.id) throw new Error(inserted.error || "שגיאה בשליחה");
      setMessages(prev => prev.some(m => m.id === inserted.id) ? prev : [...prev, inserted]);
      toast.success("הקובץ נשלח", { id: toastId });
    } catch (err: any) {
      toast.error(userMessage(err), { id: toastId });
    }
    if (fileAttachRef.current) fileAttachRef.current.value = "";
  };

  // Stage a file (from the paperclip, a drop, or a paste) instead of sending it
  // immediately — lets the user add a caption and hit send explicitly.
  const stageAttachment = (file: File) => {
    if (pendingAttachment) URL.revokeObjectURL(pendingAttachment.previewUrl);
    setPendingAttachment({ file, previewUrl: URL.createObjectURL(file) });
    textareaRef.current?.focus();
  };

  // ─── Drag & drop a file onto the chat area ────────────────────
  const handleDragEnter = (e: React.DragEvent) => {
    if (!activeConv || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragCounterRef.current++;
    setIsDraggingFile(true);
  };
  const handleDragOver = (e: React.DragEvent) => {
    if (!activeConv || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault(); // required for onDrop to fire
  };
  const handleDragLeave = (e: React.DragEvent) => {
    if (!activeConv) return;
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) setIsDraggingFile(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDraggingFile(false);
    if (!activeConv) return;
    const file = e.dataTransfer.files?.[0];
    if (file) stageAttachment(file);
  };

  // ─── Send text (+ optionally a staged attachment) ─────────────
  const handleSend = async () => {
    if (!activeConv || !user) return;
    const content = newMessage.trim();
    const attachment = pendingAttachment;
    if (!content && !attachment) return;
    setSending(true);
    // Captured before handleFileAttach (below) clears replyTo — so the quote
    // attaches to the attachment when there is one, not to the caption too.
    const replyToId = replyTo?.id || null;
    setNewMessage("");
    setPendingAttachment(null);
    if (textareaRef.current) textareaRef.current.style.height = "40px";
    try {
      if (attachment) {
        await handleFileAttach(attachment.file);
        URL.revokeObjectURL(attachment.previewUrl);
      } else {
        setReplyTo(null);
      }
      if (!content) return;

      const res = await fetch("/api/chat-messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeader()) },
        body: JSON.stringify({ conversation_id: activeConv.id, content, message_type: "text", reply_to: attachment ? null : replyToId }),
      });
      const inserted = await res.json();
      // Add immediately to state — don't wait for realtime event
      if (res.ok && inserted?.id) {
        setMessages(prev => prev.some(m => m.id === inserted.id) ? prev : [...prev, inserted]);
        lastMsgTsRef.current = inserted.created_at;
        // Admin messaging into a conversation they were only monitoring just got
        // auto-added as a real participant server-side — refresh so the sidebar/
        // header name reflects that they're now actually part of it.
        if (user.role === "admin" && !getConvMembers(activeConv).some(m => m.id === user.id)) {
          loadConversations();
        }
      } else {
        toast.error("שגיאה בשליחה");
      }
    } catch { toast.error("שגיאה בשליחה"); }
    finally { setSending(false); }
  };

  // ─── Voice recording ─────────────────────────────────────────
  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/mp4";
      const mr = new MediaRecorder(stream, { mimeType });
      audioChunksRef.current = [];
      mr.ondataavailable = e => { if (e.data.size > 0) audioChunksRef.current.push(e.data); };
      mr.onstop = () => { stream.getTracks().forEach(t => t.stop()); sendVoice(); };
      mr.start(200);
      mediaRecorderRef.current = mr;
      setRecording(true);
      setRecordSecs(0);
      recordTimerRef.current = setInterval(() => setRecordSecs(s => s + 1), 1000);
    } catch { toast.error("לא ניתן לגשת למיקרופון"); }
  };

  const stopRecording = () => {
    mediaRecorderRef.current?.stop();
    clearInterval(recordTimerRef.current);
    setRecording(false);
    setRecordSecs(0);
  };

  const cancelRecording = () => {
    if (mediaRecorderRef.current?.state === "recording") {
      mediaRecorderRef.current.ondataavailable = null;
      mediaRecorderRef.current.onstop = null;
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current.stream?.getTracks().forEach(t => t.stop());
    }
    audioChunksRef.current = [];
    clearInterval(recordTimerRef.current);
    setRecording(false);
    setRecordSecs(0);
  };

  const sendVoice = async () => {
    if (!user || !activeConv || audioChunksRef.current.length === 0) return;
    const mimeUsed = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/mp4";
    const ext = mimeUsed === "audio/webm" ? "webm" : "mp4";
    const blob = new Blob(audioChunksRef.current, { type: mimeUsed });
    const path = `voice/${activeConv.id}/${Date.now()}.${ext}`;
    const { error: uploadErr } = await supabase.storage.from("attachments").upload(path, blob);
    if (uploadErr) { toast.error(userMessage(uploadErr, "ההעלאה נכשלה")); return; }
    const { data: { publicUrl } } = supabase.storage.from("attachments").getPublicUrl(path);
    const replyToId = replyTo?.id || null;
    setReplyTo(null);
    const res = await fetch("/api/chat-messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await authHeader()) },
      body: JSON.stringify({ conversation_id: activeConv.id, content: publicUrl, message_type: "voice", reply_to: replyToId }),
    });
    const inserted = await res.json();
    if (res.ok && inserted?.id) setMessages(prev => prev.some(m => m.id === inserted.id) ? prev : [...prev, inserted]);
    else toast.error("שגיאה בשליחה");
  };

  const togglePlay = (msgId: string, url: string) => {
    if (playingVoice === msgId) {
      audioRefs.current[msgId]?.pause();
      setPlayingVoice(null);
    } else {
      if (playingVoice && audioRefs.current[playingVoice]) {
        audioRefs.current[playingVoice].pause();
      }
      if (!audioRefs.current[msgId]) {
        const a = new Audio(url);
        a.onended = () => setPlayingVoice(null);
        audioRefs.current[msgId] = a;
      }
      audioRefs.current[msgId].play();
      setPlayingVoice(msgId);
    }
  };

  // ─── Edit / Delete / Pin ──────────────────────────────────────
  const handleEditSave = async (msgId: string) => {
    if (!editContent.trim()) return;
    const res = await fetch("/api/chat-messages", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...(await authHeader()) },
      body: JSON.stringify({ id: msgId, content: editContent.trim() }),
    });
    if (res.ok) {
      setMessages(prev => prev.map(m => m.id === msgId ? { ...m, content: editContent.trim() } : m));
      setEditedIds(prev => new Set([...prev, msgId]));
      setEditingId(null);
    } else toast.error("שגיאה בעריכה");
  };

  const handleDelete = async (msgId: string) => {
    if (!confirm("למחוק הודעה זו?")) return;
    const res = await fetch(`/api/chat-messages?id=${msgId}`, { method: "DELETE", headers: await authHeader() });
    if (res.ok) setMessages(prev => prev.filter(m => m.id !== msgId));
    else toast.error("שגיאה במחיקה");
  };

  const handlePin = async (msgId: string) => {
    const isPinned = pinnedMessages.has(msgId);
    const next = new Set(pinnedMessages);
    if (isPinned) next.delete(msgId); else next.add(msgId);
    setPinnedMessages(next);
    await fetch("/api/chat-messages", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...(await authHeader()) },
      body: JSON.stringify({ id: msgId, is_pinned: !isPinned }),
    });
    toast.success(isPinned ? "הצמדה הוסרה" : "הודעה הוצמדה ✓");
  };

  // ─── Emoji reactions (via API — bypasses RLS) ────────────────
  const handleReaction = async (msgId: string, emoji: string) => {
    if (!user) return;
    setShowReactionFor(null);
    const existing = rawReactions.find(r => r.message_id === msgId && r.user_id === user.id && r.emoji === emoji);
    if (existing) {
      // Optimistic remove
      setRawReactions(prev => prev.filter(r => r.id !== existing.id));
      const res = await fetch(`/api/chat-reactions?id=${existing.id}`, { method: "DELETE", headers: await authHeader() });
      if (!res.ok) { setRawReactions(prev => [...prev, existing]); toast.error("שגיאה בהסרת תגובה"); }
    } else {
      // Optimistic add
      const tempId = `temp-${Date.now()}`;
      setRawReactions(prev => [...prev, { id: tempId, message_id: msgId, user_id: user.id, emoji }]);
      const res = await fetch("/api/chat-reactions", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeader()) },
        body: JSON.stringify({ message_id: msgId, emoji }),
      });
      const json = await res.json();
      if (!res.ok) {
        setRawReactions(prev => prev.filter(r => r.id !== tempId));
        toast.error(`שגיאה בתגובה: ${json.error}`);
      } else if (json.id) {
        setRawReactions(prev => prev.map(r => r.id === tempId ? json : r));
      }
    }
  };

  // ─── Conversations ────────────────────────────────────────────
  const handleNewPrivateChat = async (targetUser: User) => {
    if (!user) return;
    // Check the DB directly (not just locally-loaded state, which for admins holds
    // every conversation in the system) so we never create — or worse, jump into —
    // the wrong private conversation between two other people.
    const { data: mine } = await supabase.from("chat_participants").select("conversation_id").eq("user_id", user.id);
    const myConvIds = (mine || []).map(r => r.conversation_id);
    if (myConvIds.length) {
      const { data: theirs } = await supabase.from("chat_participants")
        .select("conversation_id").eq("user_id", targetUser.id).in("conversation_id", myConvIds);
      const commonIds = (theirs || []).map(r => r.conversation_id);
      if (commonIds.length) {
        const { data: convs } = await supabase.from("chat_conversations")
          .select("*, participants:chat_participants(user:users(id, full_name, avatar_url))")
          .in("id", commonIds).eq("type", "private");
        const existingConv = (convs || []).find(c => (c.participants || []).length === 2);
        if (existingConv) {
          await loadConversations();
          setActiveConv(existingConv as any);
          setShowNewChat(false);
          return;
        }
      }
    }
    try {
      const { data: conv } = await supabase.from("chat_conversations")
        .insert({ type: "private", created_by: user.id }).select().single();
      if (conv) {
        await supabase.from("chat_participants").insert([
          { conversation_id: conv.id, user_id: user.id },
          { conversation_id: conv.id, user_id: targetUser.id },
        ]);
        await loadConversations();
        setActiveConv(conv);
      }
    } catch { toast.error("שגיאה ביצירת שיחה"); }
    setShowNewChat(false);
  };

  const handleCreateGroup = async () => {
    if (!groupName.trim() || groupMembers.length === 0 || !user) return;
    try {
      const { data: conv } = await supabase.from("chat_conversations")
        .insert({ type: "group", name: groupName.trim(), created_by: user.id }).select().single();
      if (conv) {
        await supabase.from("chat_participants").insert(
          [user.id, ...groupMembers].map(uid => ({ conversation_id: conv.id, user_id: uid }))
        );
        await loadConversations();
        setActiveConv(conv);
        toast.success("הקבוצה נוצרה!");
      }
    } catch { toast.error("שגיאה ביצירת קבוצה"); }
    setShowNewGroup(false);
    setGroupName("");
    setGroupMembers([]);
  };

  const handleAddMember = async (userId: string) => {
    if (!activeConv) return;
    const { error } = await supabase.from("chat_participants")
      .insert({ conversation_id: activeConv.id, user_id: userId });
    if (!error) {
      toast.success("החבר נוסף לקבוצה");
      await loadConversations();
      // Refresh active conv
      const { data } = await supabase.from("chat_conversations")
        .select("*, participants:chat_participants(user:users(id, full_name, avatar_url))")
        .eq("id", activeConv.id).single();
      if (data) setActiveConv(data);
    }
  };

  const handleDeleteConversation = async (conv: ChatConversation, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm(`למחוק את השיחה "${getConvName(conv)}" לצמיתות? כל ההודעות יימחקו.`)) return;
    const res = await fetch(`/api/chat-conversations?id=${conv.id}`, { method: "DELETE", headers: await authHeader() });
    if (!res.ok) { toast.error("שגיאה במחיקת השיחה"); return; }
    if (activeConv?.id === conv.id) setActiveConv(null);
    toast.success("השיחה נמחקה");
    loadConversations();
  };

  const handleRemoveMember = async (userId: string) => {
    if (!activeConv) return;
    if (!confirm("להסיר חבר מהקבוצה?")) return;
    await supabase.from("chat_participants")
      .delete().eq("conversation_id", activeConv.id).eq("user_id", userId);
    toast.success("החבר הוסר מהקבוצה");
    await loadConversations();
    const { data } = await supabase.from("chat_conversations")
      .select("*, participants:chat_participants(user:users(id, full_name, avatar_url))")
      .eq("id", activeConv.id).single();
    if (data) setActiveConv(data);
  };

  // ─── Helpers ──────────────────────────────────────────────────
  const getConvName = (conv: ChatConversation) => {
    if (conv.name) return conv.name;
    const participants = conv.participants || [];
    const others = participants.filter((p: any) => p.user?.id !== user?.id).map((p: any) => p.user?.full_name).filter(Boolean);
    if (others.length === 0) return "שיחה פרטית";
    // Viewer isn't actually a participant here (e.g. admin monitoring two employees'
    // chat) — show both sides so it's clear who's talking to whom, not "with me".
    if (others.length === participants.length) return others.join(" ↔ ");
    return others.join(", ");
  };

  const getConvMembers = (conv: ChatConversation): User[] =>
    (conv.participants || []).map((p: any) => p.user).filter(Boolean) as User[];

  const msgById = Object.fromEntries(messages.map(m => [m.id, m]));
  const pinnedList = messages.filter(m => pinnedMessages.has(m.id));
  const filteredConvs = conversations.filter(c =>
    getConvName(c).toLowerCase().includes(convSearch.toLowerCase())
  );
  const displayMessages = msgSearch
    ? messages.filter(m => m.content.toLowerCase().includes(msgSearch.toLowerCase()))
    : messages;

  // Members not yet in group
  const nonMembers = activeConv
    ? users.filter(u => !getConvMembers(activeConv).some(m => m.id === u.id))
    : [];

  return (
    <div className="flex flex-col" style={{ height: "calc(100vh - 0px)" }}>
      <Header title="צ'אט" />
      <div className="flex flex-1 overflow-hidden">

        {/* ── Sidebar ── */}
        <div className="w-72 border-l border-[#E6E1D6] bg-[#fafbfc] flex flex-col shrink-0">
          <div className="p-3 border-b border-[#EFECE4] space-y-2 bg-white">
            <div className="relative">
              <Search className="absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#9A9F94]" />
              <Input placeholder="חיפוש שיחה..." value={convSearch} onChange={e => setConvSearch(e.target.value)} className="pr-9 h-8 bg-[#F5F5F0]" />
            </div>
            {/* Notification permission bar */}
            {notifPermission !== "granted" && (
              <button
                type="button"
                onClick={async (e) => {
                  e.stopPropagation();
                  if (notifPermission === "denied") {
                    toast.error("התראות חסומות — לחצי על 🔒 ליד כתובת האתר → Notifications → Allow");
                  } else {
                    const p = await Notification.requestPermission();
                    setNotifPermission(p);
                    if (p === "granted") {
                      toast.success("התראות הופעלו!");
                      new Notification("CRM — התראות פעילות ✓", { body: "תקבלי עדכונים על הודעות חדשות", icon: "/favicon.ico" });
                    }
                  }
                }}
                className="w-full flex items-center gap-2 text-xs px-2.5 py-1.5 rounded-lg border border-dashed border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100 transition-colors"
              >
                {notifPermission === "denied"
                  ? <><BellOff className="h-3.5 w-3.5 shrink-0" /> התראות חסומות — לחצי לפרטים</>
                  : <><Bell className="h-3.5 w-3.5 shrink-0" /> הפעילי התראות דסקטופ</>}
              </button>
            )}
            <div className="flex gap-2">
              <button onClick={() => setShowNewChat(true)}
                className="flex-1 flex items-center justify-center gap-1.5 text-xs bg-[#4F7A5F] text-white rounded-lg py-1.5 hover:bg-[#3E6350] font-medium transition-colors">
                <Plus className="h-3.5 w-3.5" /> שיחה חדשה
              </button>
              <button onClick={() => setShowNewGroup(true)}
                className="flex-1 flex items-center justify-center gap-1.5 text-xs border border-[#E6E1D6] bg-white rounded-lg py-1.5 hover:bg-[#EFECE4] text-[#3A433C] font-medium transition-colors">
                <Users className="h-3.5 w-3.5" /> קבוצה
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto py-1">
            {filteredConvs.length === 0 ? (
              <div className="text-center py-10 text-[#9A9F94]">
                <MessageSquare className="h-10 w-10 mx-auto mb-2 opacity-20" />
                <p className="text-sm">אין שיחות</p>
              </div>
            ) : filteredConvs.map(conv => {
              const unread = unreadByConv[conv.id] || 0;
              return (
                <div key={conv.id}
                  role="button" tabIndex={0}
                  onClick={() => { setActiveConv(conv); setReplyTo(null); setMsgSearch(""); setShowMsgSearch(false); setShowGroupSettings(false); }}
                  className={cn(
                    "flex items-center gap-3 w-full px-3 py-2.5 text-right transition-colors relative border-r-2 cursor-pointer group/conv",
                    activeConv?.id === conv.id
                      ? "bg-[#EEF3EF] border-[#4F7A5F]"
                      : "hover:bg-white border-transparent"
                  )}>
                  <div className={cn("w-10 h-10 rounded-full flex items-center justify-center text-white font-bold shrink-0 text-sm shadow-sm",
                    conv.type === "group" ? "bg-gradient-to-br from-blue-400 to-blue-600" : "bg-gradient-to-br from-[#4F7A5F] to-[#3E6350]")}>
                    {conv.type === "group" ? <Users className="h-5 w-5" /> : getConvName(conv).charAt(0)}
                  </div>
                  <div className="flex-1 min-w-0 text-right">
                    <p className={cn("font-semibold text-sm truncate", activeConv?.id === conv.id ? "text-[#24302A]" : "text-[#3A433C]")}>{getConvName(conv)}</p>
                    <p className="text-xs text-[#9A9F94] truncate">
                      {conv.type === "group" ? `קבוצה · ${conv.participants?.length ?? 0} משתתפים` : "שיחה פרטית"}
                    </p>
                  </div>
                  {unread > 0 && (
                    <span className="flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-[#4F7A5F] text-white text-[10px] font-bold shrink-0 group-hover/conv:opacity-0 transition-opacity">
                      {unread > 99 ? "99+" : unread}
                    </span>
                  )}
                  {user?.role === "admin" && (
                    <button onClick={e => handleDeleteConversation(conv, e)} title="מחק שיחה"
                      className="absolute left-2 opacity-0 group-hover/conv:opacity-100 p-1.5 rounded-lg hover:bg-red-50 text-red-400 transition-opacity shrink-0">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* ── Chat Area ── */}
        <div className="flex-1 flex overflow-hidden">
          <div
            className="flex-1 flex flex-col bg-[#F5F5F0] min-w-0 relative"
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {isDraggingFile && (
              <div className="absolute inset-0 z-50 bg-[#4F7A5F]/10 backdrop-blur-[2px] border-4 border-dashed border-[#4F7A5F] rounded-xl flex items-center justify-center pointer-events-none">
                <div className="bg-white rounded-2xl shadow-2xl px-8 py-6 flex flex-col items-center gap-2">
                  <Paperclip className="h-8 w-8 text-[#4F7A5F]" />
                  <p className="font-semibold text-[#24302A]">שחררי כאן כדי לצרף</p>
                </div>
              </div>
            )}
            {activeConv ? (
              <>
                {/* Header */}
                <div className="bg-white border-b border-[#E6E1D6] px-5 py-3 flex items-center gap-3 shrink-0">
                  <div className={cn("w-9 h-9 rounded-full flex items-center justify-center text-white font-bold shrink-0",
                    activeConv.type === "group" ? "bg-blue-500" : "bg-[#4F7A5F]")}>
                    {activeConv.type === "group" ? <Users className="h-5 w-5" /> : getConvName(activeConv).charAt(0)}
                  </div>
                  <div className="flex-1">
                    <p className="font-semibold text-[#24302A]">{getConvName(activeConv)}</p>
                    <p className="text-xs text-[#6B7268]">
                      {activeConv.type === "group" ? `${activeConv.participants?.length ?? 0} משתתפים` : "שיחה פרטית"}
                    </p>
                  </div>
                  {pinnedList.length > 0 && !showMsgSearch && (
                    <div className="flex items-center gap-1.5 text-xs text-amber-600 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-200">
                      <Pin className="h-3 w-3" /> {pinnedList.length} מוצמד
                    </div>
                  )}
                  <button onClick={e => { e.stopPropagation(); setShowMsgSearch(v => !v); if (!showMsgSearch) setTimeout(() => msgSearchRef.current?.focus(), 50); }}
                    className={cn("p-1.5 rounded-lg transition-colors", showMsgSearch ? "bg-[#4F7A5F] text-white" : "text-[#9A9F94] hover:bg-[#EFECE4]")} title="חיפוש">
                    <SearchIcon className="h-4 w-4" />
                  </button>
                  {activeConv.type === "group" && (
                    <button onClick={() => setShowGroupSettings(v => !v)}
                      className={cn("p-1.5 rounded-lg transition-colors", showGroupSettings ? "bg-[#4F7A5F] text-white" : "text-[#9A9F94] hover:bg-[#EFECE4]")} title="הגדרות קבוצה">
                      <Settings className="h-4 w-4" />
                    </button>
                  )}
                </div>

                {/* Message search bar */}
                {showMsgSearch && (
                  <div className="bg-white border-b border-[#E6E1D6] px-4 py-2 flex gap-2 shrink-0">
                    <div className="relative flex-1">
                      <SearchIcon className="absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#9A9F94]" />
                      <Input ref={msgSearchRef} placeholder="חיפוש בהודעות..." value={msgSearch} onChange={e => setMsgSearch(e.target.value)} className="pr-9 h-8" />
                    </div>
                    {msgSearch && <span className="text-xs text-[#6B7268] self-center whitespace-nowrap">{displayMessages.length} תוצאות</span>}
                    <button onClick={() => { setShowMsgSearch(false); setMsgSearch(""); }} className="text-[#9A9F94] hover:text-[#3A433C]"><X className="h-4 w-4" /></button>
                  </div>
                )}

                {/* Pinned bar */}
                {pinnedList.length > 0 && !showMsgSearch && (
                  <div className="bg-amber-50 border-b border-amber-100 px-4 py-1.5 space-y-0.5 shrink-0">
                    {pinnedList.map(pm => (
                      <div key={pm.id} className="flex items-center gap-2 text-xs text-amber-700">
                        <Pin className="h-3 w-3 shrink-0" />
                        <span className="font-medium">{pm.sender?.full_name}:</span>
                        <span className="truncate">{pm.content}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Messages */}
                <div className="flex-1 overflow-y-auto p-4 space-y-0.5 chat-bg">
                  {displayMessages.map((msg, idx) => {
                    const isOwn    = msg.sender_id === user?.id;
                    const isPinned = pinnedMessages.has(msg.id);
                    const isEdited = editedIds.has(msg.id) || (msg as any).is_edited;
                    const isEditing = editingId === msg.id;
                    const isVoice  = (msg as any).message_type === "voice";
                    const prevMsg  = displayMessages[idx - 1];
                    const showName = !isOwn && prevMsg?.sender_id !== msg.sender_id;
                    const sameGroup = !showName && !isOwn;
                    const quotedMsg = (msg as any).reply_to ? msgById[(msg as any).reply_to] : null;
                    const highlighted = msgSearch && msg.content.toLowerCase().includes(msgSearch.toLowerCase());

                    // Reactions for this message
                    const msgReactions = aggregateReactions(rawReactions.filter(r => r.message_id === msg.id));

                    return (
                      <div key={msg.id} className={cn("group flex gap-2 relative", isOwn ? "flex-row-reverse" : "")}>
                        <div className="w-7 shrink-0 flex items-end">
                          {!isOwn && showName && (
                            <div className="w-7 h-7 rounded-full bg-[#E6E1D6] flex items-center justify-center text-xs font-bold text-[#6B7268]">
                              {msg.sender?.full_name?.charAt(0) || "?"}
                            </div>
                          )}
                        </div>

                        <div className={cn("max-w-[70%] flex flex-col", isOwn ? "items-end" : "items-start", sameGroup && "mt-0.5")}>
                          {showName && <p className="text-xs text-[#9A9F94] mb-0.5 px-1">{msg.sender?.full_name}</p>}

                          {/* ── Inline action bar (no absolute = no off-screen clipping) ── */}
                          <div className={cn(
                            "flex items-center gap-0.5 mb-0.5 opacity-0 group-hover:opacity-100 transition-opacity",
                            "bg-white rounded-full shadow-sm border border-[#E6E1D6] px-1 py-0.5",
                            isOwn ? "self-end" : "self-start"
                          )}>
                            <button onClick={e => { e.nativeEvent.stopImmediatePropagation(); setShowReactionFor(showReactionFor === msg.id ? null : msg.id); }}
                              className="p-1 rounded-full hover:bg-[#EFECE4] text-[#6B7268] text-sm" title="תגובה">😊</button>
                            <button onClick={() => { setReplyTo(msg); textareaRef.current?.focus(); }}
                              className="p-1 rounded-full hover:bg-[#EFECE4] text-[#6B7268]" title="ענה">
                              <Reply className="h-3.5 w-3.5" />
                            </button>
                            <button onClick={() => handlePin(msg.id)}
                              className={cn("p-1 rounded-full hover:bg-[#EFECE4]", isPinned ? "text-amber-500" : "text-[#6B7268]")} title={isPinned ? "הסר הצמדה" : "הצמד"}>
                              <Pin className="h-3.5 w-3.5" />
                            </button>
                            {isOwn && !isVoice && (
                              <button onClick={() => { setEditingId(msg.id); setEditContent(msg.content); }}
                                className="p-1 rounded-full hover:bg-[#EFECE4] text-[#6B7268]" title="ערוך">
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {isOwn && (
                              <button onClick={() => handleDelete(msg.id)}
                                className="p-1 rounded-full hover:bg-red-50 text-red-400" title="מחק">
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>

                          {/* ── Inline emoji reaction picker ── */}
                          {showReactionFor === msg.id && (
                            <div className={cn(
                              "flex gap-1 mb-1 p-1.5 bg-white rounded-2xl shadow-md border border-[#E6E1D6] flex-wrap",
                              isOwn ? "self-end" : "self-start"
                            )} onClick={e => e.nativeEvent.stopImmediatePropagation()}>
                              {QUICK_EMOJIS.map(em => (
                                <button key={em} onClick={e => { e.nativeEvent.stopImmediatePropagation(); handleReaction(msg.id, em); }}
                                  className="text-xl hover:scale-125 transition-transform p-0.5">{em}</button>
                              ))}
                            </div>
                          )}

                          <div>

                            {/* Edit mode */}
                            {isEditing ? (
                              <div className="flex gap-2 items-end">
                                <textarea
                                  className="rounded-xl px-3 py-2 text-sm border-2 border-[#4F7A5F] focus:outline-none resize-none bg-white"
                                  value={editContent}
                                  onChange={e => setEditContent(e.target.value)}
                                  onKeyDown={e => {
                                    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleEditSave(msg.id); }
                                    if (e.key === "Escape") setEditingId(null);
                                  }}
                                  rows={2} autoFocus style={{ minWidth: "200px" }} dir="rtl"
                                />
                                <div className="flex flex-col gap-1">
                                  <button onClick={() => handleEditSave(msg.id)} className="p-1.5 rounded-full bg-[#4F7A5F] text-white"><Check className="h-3.5 w-3.5" /></button>
                                  <button onClick={() => setEditingId(null)} className="p-1.5 rounded-full bg-[#E6E1D6] text-[#6B7268]"><X className="h-3.5 w-3.5" /></button>
                                </div>
                              </div>
                            ) : (
                              <div className={cn(
                                "rounded-2xl px-3.5 py-2 text-sm shadow-sm",
                                isOwn ? "bg-[#4F7A5F] text-white rounded-tl-sm" : "bg-white text-[#24302A] rounded-tr-sm border border-[#f0f0f0]",
                                isPinned && "ring-2 ring-amber-400 ring-offset-1",
                                highlighted && "ring-2 ring-yellow-300"
                              )}>
                                {/* Reply quote */}
                                {quotedMsg && (
                                  <div className={cn("mb-2 px-2.5 py-1.5 rounded-lg text-xs border-r-2",
                                    isOwn ? "bg-[#3E6350]/40 border-white/60 text-white/90" : "bg-[#EFECE4] border-[#4F7A5F] text-[#3A433C]")}>
                                    <p className="font-semibold mb-0.5">{quotedMsg.sender?.full_name || "הודעה"}</p>
                                    <p className="truncate">{(quotedMsg as any).message_type === "voice" ? "🎤 הודעה קולית" : (quotedMsg as any).message_type === "file" ? `📎 ${quotedMsg.content}` : quotedMsg.content}</p>
                                  </div>
                                )}

                                {/* GIF / image — detected by __IMG__ prefix */}
                                {msg.content?.startsWith("__IMG__") ? (
                                  <img src={msg.content.slice(7)} alt="GIF" className="rounded-xl max-w-[240px] max-h-[200px] object-contain" loading="lazy" />
                                ) : /* File attachment */ (msg as any).message_type === "file" ? (
                                  <a href={(msg as any).file_url} target="_blank" rel="noopener noreferrer" download={msg.content}
                                    className={cn("flex items-center gap-2.5 min-w-[180px] rounded-xl px-2 py-1.5 -mx-1 transition-colors",
                                      isOwn ? "hover:bg-white/10" : "hover:bg-[#F5F5F0]")}>
                                    <div className={cn("w-9 h-9 rounded-lg flex items-center justify-center shrink-0",
                                      isOwn ? "bg-white/20" : "bg-[#EFECE4]")}>
                                      <FileText className="h-4.5 w-4.5" />
                                    </div>
                                    <span className="flex-1 min-w-0 truncate text-sm font-medium">{msg.content}</span>
                                    <Download className="h-4 w-4 shrink-0 opacity-70" />
                                  </a>
                                ) : /* Voice message */ isVoice ? (
                                  <div className="flex items-center gap-2 min-w-[160px]">
                                    <button onClick={() => togglePlay(msg.id, msg.content)}
                                      className={cn("w-8 h-8 rounded-full flex items-center justify-center shrink-0",
                                        isOwn ? "bg-white/20 hover:bg-white/30" : "bg-[#4F7A5F] text-white hover:bg-[#3E6350]")}>
                                      {playingVoice === msg.id
                                        ? <Pause className="h-4 w-4" />
                                        : <Play className="h-4 w-4 ml-0.5" />}
                                    </button>
                                    {/* Simple waveform bars */}
                                    <div className="flex items-center gap-0.5 flex-1">
                                      {[3,5,8,6,4,7,5,3,6,8,4,5].map((h, i) => (
                                        <div key={i} className={cn("rounded-full w-1 transition-all",
                                          isOwn ? "bg-white/70" : "bg-[#4F7A5F]/60",
                                          playingVoice === msg.id && "animate-pulse")}
                                          style={{ height: `${h * 2}px` }} />
                                      ))}
                                    </div>
                                    <span className={cn("text-xs shrink-0", isOwn ? "text-white/70" : "text-[#9A9F94]")}>
                                      🎤
                                    </span>
                                  </div>
                                ) : (
                                  <span className="whitespace-pre-wrap break-words">{msg.content}</span>
                                ) /* end gif/voice/text */}

                                {isEdited && !isVoice && (
                                  <span className={cn("text-xs opacity-60", isOwn ? "text-white" : "text-[#9A9F94]")}> (ערוך)</span>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Reactions */}
                          {Object.keys(msgReactions).length > 0 && (
                            <div className="flex gap-1 mt-1 flex-wrap">
                              {Object.entries(msgReactions).map(([emoji, uids]) => (
                                <button key={emoji} onClick={() => handleReaction(msg.id, emoji)}
                                  className={cn("flex items-center gap-0.5 text-xs px-1.5 py-0.5 rounded-full border transition-colors",
                                    uids.includes(user?.id || "")
                                      ? "bg-[#4F7A5F] text-white border-[#4F7A5F]"
                                      : "bg-white text-[#3A433C] border-[#E6E1D6] hover:border-[#4F7A5F]")}>
                                  {emoji} <span>{uids.length}</span>
                                </button>
                              ))}
                            </div>
                          )}

                          <div className={cn("flex items-center gap-1 mt-0.5 px-1", isOwn ? "justify-end" : "justify-start")}>
                            <p className="text-xs text-[#9A9F94]">{formatTime(msg.created_at)}</p>
                            {isOwn && (() => {
                              const otherMembers = getConvMembers(activeConv).filter(m => m.id !== user?.id);
                              const readers = readReceipts[msg.id] || [];
                              const allRead = otherMembers.length > 0 && otherMembers.every(m => readers.includes(m.id));
                              return allRead
                                ? <span className="text-[10px] font-bold text-blue-400" title="נקרא">✓✓</span>
                                : <span className="text-[10px] text-[#9A9F94]" title="נשלח">✓</span>;
                            })()}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <div ref={messagesEndRef} />

                  {typingUsers.length > 0 && (
                    <div className="flex items-center gap-2 text-xs text-[#6B7268] pr-9 mt-1">
                      <div className="flex gap-0.5">
                        {[0,1,2].map(i => (
                          <div key={i} className="w-1.5 h-1.5 rounded-full bg-[#9A9F94] animate-bounce" style={{ animationDelay: `${i * 150}ms` }} />
                        ))}
                      </div>
                      {typingUsers.join(", ")} {typingUsers.length === 1 ? "מקליד/ה..." : "מקלידים..."}
                    </div>
                  )}
                </div>

                {/* Input */}
                <div className="bg-white border-t border-[#E6E1D6] p-3 shrink-0" onClick={e => e.nativeEvent.stopImmediatePropagation()}>
                  {pendingAttachment && (
                    <div className="flex items-center gap-2 mb-2 p-2 bg-[#EEF3EF] rounded-xl border border-[#C9DCCF]">
                      {pendingAttachment.file.type.startsWith("image/") ? (
                        <img src={pendingAttachment.previewUrl} alt="" className="w-10 h-10 rounded-lg object-cover shrink-0" />
                      ) : (
                        <div className="w-10 h-10 rounded-lg bg-white flex items-center justify-center shrink-0">
                          <Paperclip className="h-4 w-4 text-[#4F7A5F]" />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-[#4F7A5F]">מצורף</p>
                        <p className="text-xs text-[#6B7268] truncate">{pendingAttachment.file.name || "תמונה"}</p>
                      </div>
                      <button
                        onClick={() => { URL.revokeObjectURL(pendingAttachment.previewUrl); setPendingAttachment(null); }}
                        className="text-[#9A9F94] hover:text-[#3A433C] shrink-0"
                      ><X className="h-4 w-4" /></button>
                    </div>
                  )}
                  {replyTo && (
                    <div className="flex items-center gap-2 mb-2 p-2 bg-[#EEF3EF] rounded-xl border border-[#C9DCCF]">
                      <Reply className="h-4 w-4 text-[#4F7A5F] shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-[#4F7A5F]">תגובה ל{replyTo.sender?.full_name}</p>
                        <p className="text-xs text-[#6B7268] truncate">
                          {(replyTo as any).message_type === "voice" ? "🎤 הודעה קולית" : (replyTo as any).message_type === "file" ? `📎 ${replyTo.content}` : replyTo.content}
                        </p>
                      </div>
                      <button onClick={() => setReplyTo(null)} className="text-[#9A9F94] hover:text-[#3A433C] shrink-0"><X className="h-4 w-4" /></button>
                    </div>
                  )}

                  {showEmojiPicker && (
                    <div className="mb-2 p-2.5 bg-[#F5F5F0] rounded-xl border border-[#E6E1D6] max-h-40 overflow-y-auto">
                      <div className="flex flex-wrap gap-1">
                        {ALL_EMOJIS.map(em => (
                          <button key={em} onClick={e => { e.nativeEvent.stopImmediatePropagation(); setNewMessage(prev => prev + em); setShowEmojiPicker(false); textareaRef.current?.focus(); }}
                            className="text-xl hover:scale-125 transition-transform p-0.5">{em}</button>
                        ))}
                      </div>
                    </div>
                  )}

                  {showGifPicker && (
                    <div className="mb-2 bg-white rounded-xl border border-[#E6E1D6] shadow-lg overflow-hidden" onClick={e => e.nativeEvent.stopImmediatePropagation()}>
                      {/* Tabs */}
                      <div className="flex items-center border-b border-[#EFECE4]">
                        <button onClick={() => setGifTab("search")}
                          className={cn("flex-1 text-xs py-2.5 font-semibold transition-colors border-b-2",
                            gifTab === "search" ? "text-[#4F7A5F] border-[#4F7A5F]" : "text-[#9A9F94] border-transparent hover:text-[#3A433C]")}>
                          חיפוש
                        </button>
                        <button onClick={() => { setGifTab("saved"); loadSavedGifs(); }}
                          className={cn("flex-1 text-xs py-2.5 font-semibold transition-colors border-b-2",
                            gifTab === "saved" ? "text-[#4F7A5F] border-[#4F7A5F]" : "text-[#9A9F94] border-transparent hover:text-[#3A433C]")}>
                          שמורים {savedGifs.length > 0 && `(${savedGifs.length})`}
                        </button>
                        <button onClick={() => { setShowGifPicker(false); setGifSearch(""); setGifResults([]); }}
                          className="px-2.5 text-[#9A9F94] hover:text-[#3A433C]">
                          <X className="h-4 w-4" />
                        </button>
                      </div>

                      {/* Search tab */}
                      {gifTab === "search" && (
                        <>
                          <div className="p-2 border-b border-[#EFECE4] flex gap-2 items-center">
                            <input
                              className="flex-1 text-sm px-3 py-1.5 rounded-lg border border-[#E6E1D6] focus:outline-none focus:border-[#4F7A5F]"
                              placeholder="חפש GIF... (לדוגמה: funny, hello, yes)"
                              value={gifSearch}
                              onChange={e => { setGifSearch(e.target.value); searchGifs(e.target.value); }}
                              dir="ltr" autoFocus
                            />
                          </div>
                          <div className="p-2 max-h-48 overflow-y-auto">
                            {gifLoading ? (
                              <p className="text-center text-sm text-[#9A9F94] py-4">טוען...</p>
                            ) : gifResults.length === 0 ? (
                              <p className="text-center text-sm text-[#9A9F94] py-4">{gifSearch ? "לא נמצאו תוצאות" : "הקלד לחיפוש GIF"}</p>
                            ) : (
                              <div className="grid grid-cols-4 gap-1.5">
                                {gifResults.map((g: any) => {
                                  const url = g.media_formats?.gif?.url || g.media_formats?.tinygif?.url;
                                  if (!url) return null;
                                  return (
                                    <button key={g.id} onClick={() => handleSendGif(url).catch(e => toast.error(userMessage(e)))}
                                      className="rounded-lg overflow-hidden hover:ring-2 hover:ring-[#4F7A5F] transition-all aspect-square bg-[#EFECE4]">
                                      <img src={g.media_formats?.tinygif?.url || url} alt={g.title} className="w-full h-full object-cover" loading="lazy" />
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </>
                      )}

                      {/* Saved tab */}
                      {gifTab === "saved" && (
                        <div className="p-2 max-h-56 overflow-y-auto">
                          <div className="mb-2">
                            <button onClick={() => gifFileRef.current?.click()}
                              className="w-full py-2 text-xs rounded-lg border border-dashed border-[#4F7A5F] text-[#4F7A5F] hover:bg-[#EEF3EF] font-medium transition-colors">
                              + העלה GIF חדש מהמחשב
                            </button>
                            <input ref={gifFileRef} type="file" accept="image/gif,.gif" className="hidden"
                              onChange={e => { const f = e.target.files?.[0]; if (f) handleGifFileUpload(f); }} />
                          </div>
                          {savedGifsLoading ? (
                            <p className="text-center text-sm text-[#9A9F94] py-4">טוען...</p>
                          ) : savedGifs.length === 0 ? (
                            <p className="text-center text-sm text-[#9A9F94] py-4">אין GIF שמורים — העלה את הראשון!</p>
                          ) : (
                            <div className="grid grid-cols-4 gap-1.5">
                              {savedGifs.map((url, i) => (
                                <button key={i} onClick={() => handleSendGif(url).catch(e => toast.error(userMessage(e)))}
                                  className="rounded-lg overflow-hidden hover:ring-2 hover:ring-[#4F7A5F] transition-all aspect-square bg-[#EFECE4]">
                                  <img src={url} alt="GIF שמור" className="w-full h-full object-cover" loading="lazy" />
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Recording UI */}
                  {recording ? (
                    <div className="flex items-center gap-3 px-2 py-2 bg-red-50 rounded-xl border border-red-200">
                      <div className="flex gap-1 items-center">
                        <div className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" />
                        <span className="text-sm font-mono text-red-600">
                          {String(Math.floor(recordSecs / 60)).padStart(2,"0")}:{String(recordSecs % 60).padStart(2,"0")}
                        </span>
                      </div>
                      <div className="flex gap-1 flex-1">
                        {[2,5,8,4,7,3,6,8,4,6,3,5].map((h, i) => (
                          <div key={i} className="w-1 rounded-full bg-red-400 animate-pulse"
                            style={{ height: `${h*2}px`, animationDelay: `${i*100}ms` }} />
                        ))}
                      </div>
                      <button onClick={cancelRecording} className="p-1.5 rounded-full bg-white text-[#9A9F94] hover:text-red-500 border border-[#E6E1D6]" title="ביטול">
                        <X className="h-4 w-4" />
                      </button>
                      <button onClick={stopRecording} className="p-2 rounded-full bg-red-500 text-white hover:bg-red-600" title="שלח">
                        <Send className="h-4 w-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex gap-2 items-end">
                      <button onClick={e => { e.nativeEvent.stopImmediatePropagation(); setShowEmojiPicker(v => !v); setShowGifPicker(false); }}
                        className={cn("p-2 rounded-lg transition-colors shrink-0",
                          showEmojiPicker ? "bg-[#4F7A5F] text-white" : "text-[#9A9F94] hover:text-[#3A433C] hover:bg-[#EFECE4]")} title="אימוג'י">
                        😊
                      </button>
                      <button onClick={e => { e.nativeEvent.stopImmediatePropagation(); setShowGifPicker(v => !v); setShowEmojiPicker(false); }}
                        className={cn("p-2 rounded-lg transition-colors shrink-0 text-xs font-bold",
                          showGifPicker ? "bg-[#4F7A5F] text-white" : "text-[#9A9F94] hover:text-[#3A433C] hover:bg-[#EFECE4]")} title="GIF">
                        GIF
                      </button>
                      <button onClick={e => { e.nativeEvent.stopImmediatePropagation(); fileAttachRef.current?.click(); }}
                        className="p-2 rounded-lg transition-colors shrink-0 text-[#9A9F94] hover:text-[#3A433C] hover:bg-[#EFECE4]" title="צרף קובץ">
                        <Paperclip className="h-4 w-4" />
                      </button>
                      <input ref={fileAttachRef} type="file" className="hidden"
                        onChange={e => { const f = e.target.files?.[0]; if (f) stageAttachment(f); e.target.value = ""; }} />
                      <textarea
                        ref={textareaRef}
                        className="flex-1 rounded-xl border border-[#E6E1D6] px-3 py-2 text-sm focus:outline-none focus:border-[#4F7A5F] resize-none bg-white"
                        placeholder={pendingAttachment ? "הוסף כיתוב (אופציונלי)..." : "כתוב הודעה... (Enter לשליחה, Shift+Enter לשורה חדשה)"}
                        value={newMessage}
                        onChange={e => {
                          setNewMessage(e.target.value);
                          e.target.style.height = "auto";
                          e.target.style.height = Math.min(e.target.scrollHeight, 120) + "px";
                          broadcastTyping();
                        }}
                        onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
                        onPaste={e => {
                          const item = Array.from(e.clipboardData.items).find(i => i.type.startsWith("image/"));
                          if (!item) return; // no image on the clipboard — let normal text paste happen
                          e.preventDefault();
                          const file = item.getAsFile();
                          if (file) stageAttachment(file);
                        }}
                        rows={1} style={{ maxHeight: "120px", minHeight: "40px" }} dir="rtl"
                      />
                      {newMessage.trim() || pendingAttachment ? (
                        <Button onClick={handleSend} loading={sending} size="icon" className="shrink-0"><Send className="h-4 w-4" /></Button>
                      ) : (
                        <button onMouseDown={startRecording} onTouchStart={startRecording}
                          className="p-2.5 rounded-xl bg-[#EFECE4] text-[#6B7268] hover:bg-[#4F7A5F] hover:text-white transition-colors shrink-0" title="לחץ להקלטה">
                          <Mic className="h-5 w-5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <div className="w-20 h-20 bg-white rounded-2xl shadow-md flex items-center justify-center mx-auto mb-4 border border-[#E6E1D6]">
                    <MessageSquare className="h-10 w-10 text-[#4F7A5F] opacity-60" />
                  </div>
                  <p className="text-lg font-semibold text-[#3A433C]">בחר שיחה להתחלה</p>
                  <p className="text-sm text-[#9A9F94] mt-1">או פתח שיחה חדשה מהתפריט הצד</p>
                </div>
              </div>
            )}
          </div>

          {/* ── Group Settings Panel ── */}
          {showGroupSettings && activeConv?.type === "group" && (
            <div className="w-64 bg-white border-r border-[#E6E1D6] flex flex-col shrink-0 overflow-y-auto">
              <div className="p-4 border-b border-[#EFECE4]">
                <p className="font-semibold text-[#24302A]">הגדרות קבוצה</p>
                <p className="text-xs text-[#6B7268] mt-0.5">{getConvName(activeConv)}</p>
              </div>

              {/* Members list */}
              <div className="p-3">
                <p className="text-xs font-semibold text-[#6B7268] uppercase tracking-wide mb-2">חברים ({getConvMembers(activeConv).length})</p>
                <div className="space-y-1">
                  {getConvMembers(activeConv).map(member => (
                    <div key={member.id} className="flex items-center gap-2 p-2 rounded-lg hover:bg-[#F5F5F0] group">
                      <div className="w-8 h-8 rounded-full bg-[#4F7A5F] flex items-center justify-center text-white text-xs font-bold shrink-0">
                        {member.full_name.charAt(0)}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-[#24302A] truncate">{member.full_name}</p>
                        {member.id === activeConv.created_by && (
                          <p className="text-[10px] text-[#4F7A5F]">מנהל</p>
                        )}
                      </div>
                      {member.id !== user?.id && activeConv.created_by === user?.id && (
                        <button onClick={() => handleRemoveMember(member.id)}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-red-50 text-red-400 transition-all" title="הסר">
                          <UserMinus className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Add members */}
              {nonMembers.length > 0 && activeConv.created_by === user?.id && (
                <div className="p-3 border-t border-[#EFECE4]">
                  <p className="text-xs font-semibold text-[#6B7268] uppercase tracking-wide mb-2">הוסף חברים</p>
                  <div className="space-y-1">
                    {nonMembers.map(u => (
                      <button key={u.id} onClick={() => handleAddMember(u.id)}
                        className="flex items-center gap-2 w-full p-2 rounded-lg hover:bg-[#EEF3EF] text-right">
                        <div className="w-7 h-7 rounded-full bg-[#E6E1D6] flex items-center justify-center text-xs font-bold text-[#6B7268] shrink-0">
                          {u.full_name.charAt(0)}
                        </div>
                        <span className="text-sm text-[#3A433C] flex-1 truncate">{u.full_name}</span>
                        <UserPlus className="h-3.5 w-3.5 text-[#4F7A5F]" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Leave group */}
              <div className="p-3 border-t border-[#EFECE4] mt-auto">
                <button
                  onClick={async () => {
                    if (!confirm("לעזוב את הקבוצה?")) return;
                    await supabase.from("chat_participants").delete().eq("conversation_id", activeConv.id).eq("user_id", user!.id);
                    setActiveConv(null);
                    setShowGroupSettings(false);
                    await loadConversations();
                    toast.success("עזבת את הקבוצה");
                  }}
                  className="w-full text-sm text-red-500 hover:text-red-700 py-1.5 flex items-center justify-center gap-1.5"
                >
                  <UserMinus className="h-4 w-4" /> עזוב קבוצה
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── New Private Chat Modal ── */}
      {showNewChat && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center" onClick={() => setShowNewChat(false)}>
          <div className="bg-white rounded-2xl shadow-xl p-5 w-80 max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-[#24302A]">שיחה חדשה</h3>
              <button onClick={() => setShowNewChat(false)} className="text-[#9A9F94]"><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-1 overflow-y-auto">
              {users.map(u => (
                <button key={u.id} onClick={() => handleNewPrivateChat(u)}
                  className="flex items-center gap-3 w-full p-2.5 rounded-xl hover:bg-[#EEF3EF] text-right">
                  <div className="w-9 h-9 rounded-full bg-[#4F7A5F] flex items-center justify-center text-white font-bold text-sm shrink-0">{u.full_name.charAt(0)}</div>
                  <div className="text-right">
                    <p className="text-sm font-medium text-[#24302A]">{u.full_name}</p>
                    <p className="text-xs text-[#9A9F94]">{u.email}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── New Group Modal ── */}
      {showNewGroup && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center" onClick={() => setShowNewGroup(false)}>
          <div className="bg-white rounded-2xl shadow-xl p-5 w-96 max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-[#24302A]">קבוצה חדשה</h3>
              <button onClick={() => setShowNewGroup(false)} className="text-[#9A9F94]"><X className="h-4 w-4" /></button>
            </div>
            <Input placeholder="שם הקבוצה" value={groupName} onChange={e => setGroupName(e.target.value)} className="mb-3" dir="rtl" />
            <p className="text-xs text-[#6B7268] mb-2">בחר משתתפים:</p>
            <div className="space-y-1 overflow-y-auto flex-1 mb-4">
              {users.map(u => (
                <label key={u.id} className="flex items-center gap-3 p-2 rounded-xl hover:bg-[#F5F5F0] cursor-pointer">
                  <input type="checkbox" checked={groupMembers.includes(u.id)}
                    onChange={e => setGroupMembers(prev => e.target.checked ? [...prev, u.id] : prev.filter(id => id !== u.id))}
                    className="w-4 h-4 accent-[#4F7A5F] shrink-0" />
                  <div className="w-8 h-8 rounded-full bg-[#4F7A5F] flex items-center justify-center text-white text-xs font-bold shrink-0">{u.full_name.charAt(0)}</div>
                  <span className="text-sm text-[#24302A]">{u.full_name}</span>
                </label>
              ))}
            </div>
            <Button onClick={handleCreateGroup} disabled={!groupName.trim() || groupMembers.length === 0} className="w-full">
              <Users className="h-4 w-4" />
              צור קבוצה{groupMembers.length > 0 ? ` (${groupMembers.length} משתתפים)` : ""}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
