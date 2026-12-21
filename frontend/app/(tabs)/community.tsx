import { LoadingState } from "@/src/components/LoadingState";
import { Alert } from "@/src/components/ui/alert";
import React, { useCallback, useRef, useState } from "react";
import {
  View, Text, StyleSheet, ScrollView, Pressable, TextInput,
  ActivityIndicator, KeyboardAvoidingView, Platform, Linking,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { api, apiUpload, getProtectedFileUrl } from "@/src/api/client";
import { useAuth } from "@/src/auth/AuthContext";
import { relativeTime } from "@/src/utils/format";
import { success as hapticSuccess } from "@/src/utils/haptics";
import { errorMessage, LoadError } from "@/src/components/LoadError";

// ─── White scheme with black buttons (matches the clean light look) ───────────
const C = {
  bg: "#F2F2F7",
  card: "#FFFFFF",
  border: "#E5E5EA",
  divider: "#E5E5EA",
  text: "#000000",
  textSecondary: "#6C6C70",
  textTertiary: "#62626A",
  accent: "#000000",
  accentSoft: "rgba(0,0,0,0.06)",
  blue: "#000000",
  green: "#176634",
  amber: "#935200",
};

const FILTERS: { key: string; label: string; icon: any }[] = [
  { key: "all", label: "All Posts", icon: null },
  { key: "announcement", label: "Announcements", icon: "megaphone-outline" },
  { key: "event", label: "Events", icon: "calendar-outline" },
  { key: "recognition", label: "Recognition", icon: "star-outline" },
];

const TYPE_META: Record<string, { label: string; color: string; bg: string; icon: any }> = {
  announcement: { label: "Announcement", color: C.accent, bg: C.accentSoft, icon: "megaphone" },
  event: { label: "Event", color: C.amber, bg: "rgba(199,119,0,0.10)", icon: "calendar" },
  recognition: { label: "Recognition", color: C.green, bg: "rgba(47,174,89,0.10)", icon: "star" },
};

function initials(name?: string) {
  return (name || "?")
    .split(" ")
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function AvatarCircle({ name, size = 44 }: { name?: string; size?: number }) {
  return (
    <View style={{
      width: size, height: size, borderRadius: size / 2,
      backgroundColor: C.accentSoft, alignItems: "center", justifyContent: "center",
    }}>
      <Text style={{ color: C.accent, fontSize: size * 0.36, fontWeight: "700" }}>{initials(name)}</Text>
    </View>
  );
}

export default function Community() {
  const { user } = useAuth();
  const router = useRouter();
  const { postId } = useLocalSearchParams<{ postId?: string }>();
  const [posts, setPosts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const [draft, setDraft] = useState("");
  const submittingPost = useRef(false);
  const submittingReply = useRef(false);
  const [posting, setPosting] = useState(false);
  const [openComments, setOpenComments] = useState<string | null>(null);
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [sendingReply, setSendingReply] = useState<string | null>(null);
  const loadVersion = useRef(0);
  const [next, setNext] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [reacting, setReacting] = useState<string | null>(null);
  const [pendingAttachment, setPendingAttachment] = useState<{ url: string; name: string; kind: string; size: number } | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [loadError, setLoadError] = useState("");
  const composerInputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const isAdmin = user?.role === "admin";

  const load = useCallback(async (f: string, before?: string) => {
    const version = ++loadVersion.current;
    setLoadError("");
    setLoadingMore(!!before);
    try {
      const query = new URLSearchParams({ limit: "25" });
      if (postId) query.set("post_id", postId);
      else if (f !== "all") query.set("type", f);
      if (before) query.set("before", before);
      const d = await api(`/community/posts?${query}`);
      if (version !== loadVersion.current) return;
      setPosts(previous => before ? [...previous, ...d.posts] : d.posts);
      setNext(d.next_cursor);
    } catch (error) {
      if (version === loadVersion.current) setLoadError(errorMessage(error, "Unable to load community posts."));
    } finally {
      if (version === loadVersion.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [postId]);

  useFocusEffect(useCallback(() => {
    setLoading(true);
    if (postId) {
      setOpenComments(postId);
      scrollRef.current?.scrollTo({ y: 0, animated: false });
    }
    load(filter);
    return () => { loadVersion.current += 1; };
  }, [load, filter, postId]));

  const pickAttachment = async () => {
    if (attaching) return;
    setAttaching(true);
    try {
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.6 });
      if (r.canceled || !r.assets[0]) return;
      const asset = r.assets[0];
      const uploaded = await apiUpload<{ url: string; name: string; content_type: string; size: number; kind: string }>(
        "/uploads",
        { uri: asset.uri, name: asset.fileName || "photo.jpg", type: asset.mimeType || "image/jpeg" }
      );
      setPendingAttachment({ url: uploaded.url, name: uploaded.name, kind: uploaded.kind, size: uploaded.size });
    } catch (e: any) {
      Alert.alert("Attachment failed", e.message || "Could not select or upload the photo.");
    } finally {
      setAttaching(false);
    }
  };

  const submitPost = async () => {
    const body = draft.trim();
    if (!body || submittingPost.current || attaching) return;
    submittingPost.current = true;
    setPosting(true);
    try {
      const attachments = pendingAttachment
        ? [{ url: pendingAttachment.url, name: pendingAttachment.name, kind: pendingAttachment.kind, size_label: `${Math.round(pendingAttachment.size / 1024)} KB` }]
        : [];
      await api("/community/posts", { method: "POST", body: { body, type: "post", attachments } });
      hapticSuccess();
      setDraft("");
      setPendingAttachment(null);
      setSearchOpen(false);
      setSearchQuery("");
      if (filter === "all") await load("all");
      else setFilter("all");
    } catch (error) {
      Alert.alert("Post failed", errorMessage(error, "Unable to publish your post."));
    } finally {
      submittingPost.current = false;
      setPosting(false);
    }
  };

  const canManage = (p: any) => isAdmin || p.author_id === user?.id;

  const openAttachment = async (path?: string) => {
    if (!path) return;
    try {
      await Linking.openURL(await getProtectedFileUrl(path));
    } catch (e: any) {
      Alert.alert("Could not open file", e.message || "The file link could not be created.");
    }
  };

  const deletePost = (id: string) => {
    Alert.alert("Delete post", "Remove this post for everyone?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete", style: "destructive", onPress: async () => {
          setDeleting(id);
          try {
            const result = await api(`/community/posts/${id}`, { method: "DELETE" });
            if (!result?.deleted) throw new Error("Removal was not confirmed. Refresh to check this post.");
            setPosts(prev => prev.filter(p => p.id !== id));
            if (next === id || loadingMore) await load(filter);
          } catch (error) {
            Alert.alert("Delete failed", errorMessage(error, "Unable to delete this post."));
          } finally {
            setDeleting(null);
          }
        },
      },
    ]);
  };

  const startEdit = (p: any) => {
    setEditingPostId(p.id);
    setEditDraft(p.body || "");
    setOpenComments(null);
  };

  const cancelEdit = () => {
    setEditingPostId(null);
    setEditDraft("");
  };

  const saveEdit = async (id: string) => {
    const body = editDraft.trim();
    if (!body || savingEdit) return;
    setSavingEdit(true);
    try {
      const post = posts.find((p) => p.id === id);
      const updated = await api(`/community/posts/${id}`, {
        method: "PUT",
        body: { body, attachments: post?.attachments || [] },
      });
      setPosts((prev) => prev.map((p) => (p.id === id ? updated : p)));
      setEditingPostId(null);
      setEditDraft("");
    } catch (e: any) {
      Alert.alert("Error", e.message || "Could not update post");
    }
    setSavingEdit(false);
  };

  const toggleLike = async (id: string) => {
    if (reacting) return;
    setReacting(id);
    try {
      const updated = await api(`/community/posts/${id}/like`, { method: "POST" });
      setPosts(prev => prev.map(p => p.id === id
        ? { ...p, liked_by_me: updated.liked_by_me, like_count: updated.like_count } : p));
    } catch (error) {
      Alert.alert("Update failed", errorMessage(error, "Unable to update this reaction."));
    } finally {
      setReacting(null);
    }
  };

  const submitComment = async (id: string) => {
    const body = commentDrafts[id]?.trim();
    if (!body || submittingReply.current) return;
    submittingReply.current = true;
    setSendingReply(id);
    try {
      const updated = await api(`/community/posts/${id}/comments`, { method: "POST", body: { body } });
      setPosts((prev) => prev.map((p) => (p.id === id ? updated : p)));
      setCommentDrafts((prev) => ({ ...prev, [id]: "" }));
    } catch (error) {
      Alert.alert("Comment failed", errorMessage(error, "Unable to publish your comment."));
    } finally {
      submittingReply.current = false;
      setSendingReply(null);
    }
  };

  const filteredPosts = posts.filter((p) => {
    if (postId) return p.id === postId;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      (p.body || "").toLowerCase().includes(q) ||
      (p.title || "").toLowerCase().includes(q) ||
      (p.author_name || "").toLowerCase().includes(q) ||
      (p.author_handle || "").toLowerCase().includes(q)
    );
  });

  const focusComposer = () => {
    setSearchOpen(false);
    setSearchQuery("");
    composerInputRef.current?.focus();
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={{ paddingBottom: 120 }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* Header */}
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Community</Text>
              <Text style={styles.subtitle}>{postId ? "Replies to your post" : "Updates & announcements from your team"}</Text>
            </View>
            {postId ? (
              <Pressable accessibilityRole="button" hitSlop={10} onPress={() => {
                setFilter("all");
                setSearchQuery("");
                setOpenComments(null);
                router.setParams({ postId: "" });
              }}>
                <Text style={styles.chipText}>All posts</Text>
              </Pressable>
            ) : <View style={styles.headerIcons}>
              <Pressable
                hitSlop={10}
                style={styles.iconBtn}
                onPress={() => { setSearchQuery(""); setSearchOpen(!searchOpen); }}
                accessibilityLabel={searchOpen ? "Close search" : "Search"}
                accessibilityRole="button"
              >
                <Ionicons name={searchOpen ? "close" : "search"} size={18} color={C.text} />
              </Pressable>
              <Pressable
                hitSlop={10}
                style={styles.composeBtn}
                onPress={focusComposer}
                accessibilityLabel="Create post"
                accessibilityRole="button"
              >
                <Ionicons name="create-outline" size={18} color="#FFFFFF" />
              </Pressable>
            </View>}
          </View>

          <View style={{ paddingHorizontal: 20 }}>
            {!postId && <>
            {/* Search bar */}
            {searchOpen && (
              <View style={styles.searchBar}>
                <Ionicons name="search" size={16} color={C.textTertiary} />
                <TextInput
                  testID="search-input"
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  accessibilityLabel="Search loaded posts"
                  placeholder="Search loaded posts…"
                  placeholderTextColor={C.textTertiary}
                  style={styles.searchInput}
                  autoFocus
                />
              </View>
            )}

            {/* Composer */}
            <View style={styles.composer} testID="composer-card">
              <View style={styles.composerTop}>
                <AvatarCircle name={user?.full_name} size={40} />
                <View style={{ marginLeft: 10 }}>
                  <Text style={styles.composerName}>{user?.full_name}</Text>
                  <View style={styles.audienceRow}>
                    <Ionicons name="people-outline" size={13} color={C.textSecondary} />
                    <Text style={styles.audienceText}>All Staff</Text>
                  </View>
                </View>
              </View>
              <View style={styles.composerInputRow}>
                <TextInput
                  ref={composerInputRef}
                  testID="composer-input"
                  accessibilityLabel="Share an update with all staff"
                  editable={!posting}
                  maxLength={4000}
                  value={draft}
                  onChangeText={setDraft}
                  placeholder="Share an update with your team..."
                  placeholderTextColor={C.textTertiary}
                  style={styles.composerInput}
                  multiline
                />
              </View>
              {pendingAttachment && (
                <View style={styles.pendingAttachment}>
                  <Ionicons name={pendingAttachment.kind === "image" ? "image" : "document"} size={16} color={C.accent} />
                  <Text style={styles.pendingAttachmentName} numberOfLines={1}>{pendingAttachment.name}</Text>
                  <Pressable testID="remove-attachment" disabled={posting} style={styles.iconTarget} onPress={() => setPendingAttachment(null)} hitSlop={8} accessibilityLabel="Remove attachment" accessibilityRole="button">
                    <Ionicons name="close-circle" size={16} color={C.textTertiary} />
                  </Pressable>
                </View>
              )}
              <View style={styles.composerToolbar}>
                <View style={{ flexDirection: "row", gap: 16, alignItems: "center" }}>
                  <Pressable testID="attach-photo-btn" onPress={pickAttachment} disabled={attaching || posting} style={styles.iconTarget} hitSlop={6} accessibilityLabel="Attach photo" accessibilityRole="button">
                    {attaching
                      ? <ActivityIndicator size="small" color={C.textSecondary} />
                      : <Ionicons name="image-outline" size={19} color={pendingAttachment ? C.accent : C.textSecondary} />}
                  </Pressable>
                </View>
                <Pressable
                  testID="post-btn"
                  onPress={submitPost}
                  disabled={!draft.trim() || posting || attaching}
                  style={[styles.postBtn, (!draft.trim() || posting || attaching) && styles.postBtnDisabled]}
                  accessibilityLabel="Post"
                  accessibilityRole="button"
                  accessibilityState={{ disabled: !draft.trim() || posting || attaching }}
                >
                  {posting
                    ? <ActivityIndicator color={C.accent} size="small" />
                    : <Text style={[styles.postBtnText, (!draft.trim() || attaching) && styles.postBtnTextDisabled]}>Post</Text>}
                </Pressable>
              </View>
            </View>

            {/* Filter chips */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 18 }}>
              <View accessibilityRole="tablist" accessibilityLabel="Filter posts" style={{ flexDirection: "row", gap: 8 }}>
                {FILTERS.map((f) => {
                  const active = filter === f.key;
                  return (
                    <Pressable
                      key={f.key}
                      testID={`filter-${f.key}`}
                      onPress={() => setFilter(f.key)}
                      style={[styles.chip, active && styles.chipActive]}
                      accessibilityLabel={f.label}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: active }}
                    >
                      {f.icon && <Ionicons name={f.icon} size={13} color={active ? "#FFFFFF" : C.accent} />}
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>{f.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>
            </>}

            {/* Feed */}
            {loading ? (
              <LoadingState title="Loading community posts" detail="Getting the latest team updates." compact />
            ) : loadError ? (
              <LoadError message={loadError} onRetry={() => load(filter)} />
            ) : filteredPosts.length === 0 ? (
              <Text style={styles.empty}>{postId ? "This post is no longer available." : searchQuery ? "No posts match your search" : "Nothing here yet"}</Text>
            ) : (
              filteredPosts.map((p) => {
                const meta = TYPE_META[p.type];
                const showComments = openComments === p.id;
                return (
                  <View key={p.id} testID={`post-${p.id}`} style={styles.postCard}>
                    <View style={styles.postHeaderRow}>
                      <AvatarCircle name={p.author_name} size={40} />
                      <View style={{ flex: 1, marginLeft: 10 }}>
                        <Text style={styles.postAuthor}>{p.author_name}</Text>
                        <Text style={styles.postMeta}>@{p.author_handle} · {relativeTime(p.created_at)}</Text>
                      </View>
                      {canManage(p) && (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                          <Pressable testID={`post-edit-${p.id}`} style={styles.iconTarget} disabled={savingEdit || !!deleting} onPress={() => startEdit(p)} hitSlop={8} accessibilityLabel="Edit post" accessibilityRole="button">
                            <Ionicons name="pencil-outline" size={16} color={C.textTertiary} />
                          </Pressable>
                          <Pressable testID={`post-menu-${p.id}`} style={styles.iconTarget} disabled={savingEdit || !!deleting} onPress={() => deletePost(p.id)} hitSlop={8} accessibilityLabel="Delete post" accessibilityRole="button">
                            {deleting === p.id ? <ActivityIndicator size="small" color={C.text} /> : <Ionicons name="trash-outline" size={16} color={C.textTertiary} />}
                          </Pressable>
                        </View>
                      )}
                    </View>

                    {meta && (
                      <View style={[styles.typeBadge, { backgroundColor: meta.bg }]}>
                        <Ionicons name={meta.icon} size={11} color={meta.color} />
                        <Text style={[styles.typeBadgeText, { color: meta.color }]}>{meta.label}</Text>
                      </View>
                    )}

                    {p.title && <Text style={styles.postTitle}>{p.title}</Text>}
                    {editingPostId === p.id ? (
                      <View>
                        <TextInput
                          testID={`post-edit-input-${p.id}`}
                          accessibilityLabel="Edit post message" maxLength={4000} editable={!savingEdit}
                          value={editDraft}
                          onChangeText={setEditDraft}
                          style={styles.editInput}
                          multiline
                          placeholder="Edit your post..."
                          placeholderTextColor={C.textTertiary}
                          autoFocus
                        />
                        <View style={{ flexDirection: "row", gap: 10, marginTop: 10 }}>
                          <Pressable
                            accessibilityRole="button" testID={`post-edit-save-${p.id}`}
                            onPress={() => saveEdit(p.id)}
                            disabled={!editDraft.trim() || savingEdit}
                            style={[styles.editBtn, (!editDraft.trim() || savingEdit) && styles.editBtnDisabled]}
                          >
                            {savingEdit
                              ? <ActivityIndicator color="#FFFFFF" size="small" />
                              : <Text style={styles.editBtnText}>Save</Text>}
                          </Pressable>
                          <Pressable
                            accessibilityRole="button" testID={`post-edit-cancel-${p.id}`}
                            onPress={cancelEdit}
                            disabled={savingEdit}
                            style={styles.editBtnSecondary}
                          >
                            <Text style={styles.editBtnSecondaryText}>Cancel</Text>
                          </Pressable>
                        </View>
                      </View>
                    ) : (
                      <Text style={styles.postBody}>{p.body}</Text>
                    )}

                    {p.attachments?.map((a: any, i: number) => (
                      <Pressable
                        key={i}
                        testID={`attachment-${p.id}-${i}`}
                        style={styles.attachmentCard}
                        onPress={() => openAttachment(a.url)}
                        accessibilityLabel={`Open ${a.name} ${(a.kind || "file").toUpperCase()} · ${a.size_label || (a.size ? Math.ceil(a.size / 1024) + " KB" : "")}`}
                        accessibilityRole="button"
                      >
                        <View style={styles.attachmentIcon}>
                          <Ionicons name={a.kind === "image" ? "image" : "document"} size={18} color={C.blue} />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.attachmentName} numberOfLines={1}>{a.name}</Text>
                          <Text style={styles.attachmentSub}>{(a.kind || "file").toUpperCase()} · {a.size_label || (a.size ? Math.ceil(a.size / 1024) + " KB" : "")}</Text>
                        </View>
                        <Ionicons name="download-outline" size={18} color={C.textSecondary} />
                      </Pressable>
                    ))}

                    <View style={styles.postFooter}>
                      <Pressable testID={`like-${p.id}`} disabled={!!reacting} onPress={() => toggleLike(p.id)} style={styles.footerBtn} hitSlop={6} accessibilityLabel={`${p.liked_by_me ? "Unlike" : "Like"}, ${p.like_count} ${p.like_count === 1 ? "like" : "likes"}`} accessibilityRole="button">
                        <Ionicons name={p.liked_by_me ? "heart" : "heart-outline"} size={17} color={p.liked_by_me ? "#E13B3B" : C.textSecondary} />
                        <Text style={styles.footerCount}>{p.like_count}</Text>
                      </Pressable>
                      <Pressable
                        testID={`comment-toggle-${p.id}`}
                        onPress={() => setOpenComments(showComments ? null : p.id)}
                        style={styles.footerBtn}
                        hitSlop={6}
                        accessibilityLabel={`${showComments ? "Hide comments" : "Show comments"}, ${p.comment_count} ${p.comment_count === 1 ? "reply" : "replies"}`}
                        accessibilityRole="button"
                      >
                        <Ionicons name="chatbubble-outline" size={16} color={C.textSecondary} />
                        <Text style={styles.footerCount}>{p.comment_count}</Text>
                      </Pressable>
                      <Text style={styles.seenBy}>Seen by {p.seen_count}</Text>
                    </View>

                    {showComments && (
                      <View style={styles.commentsBlock}>
                        {p.comments.map((c: any) => (
                          <View key={c.id} style={styles.commentRow}>
                            <AvatarCircle name={c.user_name} size={28} />
                            <View style={{ flex: 1, marginLeft: 8 }}>
                              <Text style={styles.commentAuthor}>{c.user_name}</Text>
                              <Text style={styles.commentBody}>{c.body}</Text>
                            </View>
                          </View>
                        ))}
                        <View style={styles.commentInputRow}>
                          <TextInput
                            testID={`comment-input-${p.id}`}
                            accessibilityLabel="Write a comment" maxLength={1000} editable={sendingReply !== p.id}
                            value={commentDrafts[p.id] ?? ""}
                            onChangeText={(value) => setCommentDrafts((prev) => ({ ...prev, [p.id]: value }))}
                            placeholder="Write a comment..."
                            placeholderTextColor={C.textTertiary}
                            style={styles.commentInput}
                          />
                          <Pressable testID={`comment-send-${p.id}`} style={styles.iconTarget} disabled={!!sendingReply || !commentDrafts[p.id]?.trim()} onPress={() => submitComment(p.id)} hitSlop={8} accessibilityLabel="Send comment" accessibilityRole="button">
                            <Ionicons name="send" size={17} color={C.accent} />
                          </Pressable>
                        </View>
                      </View>
                    )}
                  </View>
                );
              })
            )}
            {!loading && !loadError && next && (
              <Pressable accessibilityRole="button" disabled={loadingMore} onPress={() => load(filter, next)}
                style={{ minHeight: 44, justifyContent: "center", alignItems: "center" }}>
                <Text style={styles.chipText}>{loadingMore ? "Loading…" : "Load older posts"}</Text>
              </Pressable>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },

  header: { flexDirection: "row", alignItems: "flex-start", paddingHorizontal: 20, paddingTop: 6, paddingBottom: 16 },
  title: { color: C.text, fontSize: 30, fontWeight: "700", letterSpacing: -0.5 },
  subtitle: { color: C.textSecondary, fontSize: 13.5, marginTop: 2 },
  headerIcons: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4 },
  iconBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: C.card, alignItems: "center", justifyContent: "center", shadowColor: "#000", shadowOpacity: 0.05, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } },
  composeBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: C.accent, alignItems: "center", justifyContent: "center" },

  searchBar: {
    flexDirection: "row", alignItems: "center", gap: 10,
    backgroundColor: C.card, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12,
    marginBottom: 16, shadowColor: "#000", shadowOpacity: 0.04, shadowRadius: 4, shadowOffset: { width: 0, height: 1 },
  },
  searchInput: { flex: 1, color: C.text, fontSize: 15 },

  composer: { backgroundColor: C.card, borderRadius: 18, padding: 16, marginBottom: 18, shadowColor: "#000", shadowOpacity: 0.05, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
  composerTop: { flexDirection: "row", alignItems: "center" },
  composerName: { color: C.text, fontSize: 15, fontWeight: "600" },
  audienceRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 },
  audienceText: { color: C.textSecondary, fontSize: 12.5 },
  composerInputRow: { flexDirection: "row", alignItems: "flex-start", marginTop: 14, gap: 8 },
  composerInput: { flex: 1, minWidth: 0, color: C.text, fontSize: 15, minHeight: 22, maxHeight: 100, paddingTop: 0 },
  composerToolbar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 16, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.divider },
  postBtn: { backgroundColor: C.accent, paddingHorizontal: 20, paddingVertical: 9, borderRadius: 20, minWidth: 66, alignItems: "center" },
  postBtnText: { color: "#FFFFFF", fontSize: 14, fontWeight: "600" },
  postBtnDisabled: { backgroundColor: C.accentSoft },
  postBtnTextDisabled: { color: C.textSecondary },

  pendingAttachment: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: C.accentSoft, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, marginTop: 10 },
  pendingAttachmentName: { flex: 1, color: C.accent, fontSize: 12.5, fontWeight: "500" },

  chip: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: C.accentSoft, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20 },
  chipActive: { backgroundColor: C.accent },
  chipText: { color: C.accent, fontSize: 13, fontWeight: "500" },
  chipTextActive: { color: "#FFFFFF" },

  empty: { color: C.textSecondary, textAlign: "center", marginTop: 40, fontSize: 15 },

  postCard: { backgroundColor: C.card, borderRadius: 18, padding: 16, marginBottom: 14, shadowColor: "#000", shadowOpacity: 0.04, shadowRadius: 5, shadowOffset: { width: 0, height: 1 } },
  postHeaderRow: { flexDirection: "row", alignItems: "center" },
  postAuthor: { color: C.text, fontSize: 15, fontWeight: "600" },
  postMeta: { color: C.textSecondary, fontSize: 12.5, marginTop: 1 },
  typeBadge: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", paddingHorizontal: 9, paddingVertical: 4, borderRadius: 10, marginTop: 10 },
  typeBadgeText: { fontSize: 11, fontWeight: "700" },
  postTitle: { color: C.text, fontSize: 16.5, fontWeight: "700", marginTop: 10 },
  postBody: { color: C.text, fontSize: 14.5, lineHeight: 21, marginTop: 6 },
  editInput: { color: C.text, fontSize: 14.5, lineHeight: 21, marginTop: 6, borderWidth: 1, borderColor: C.border, borderRadius: 12, padding: 10, minHeight: 80, textAlignVertical: "top" },
  editBtn: { backgroundColor: C.accent, paddingHorizontal: 18, paddingVertical: 9, borderRadius: 20, minWidth: 66, alignItems: "center" },
  editBtnDisabled: { backgroundColor: C.textSecondary },
  editBtnText: { color: "#FFFFFF", fontSize: 14, fontWeight: "600" },
  editBtnSecondary: { backgroundColor: C.bg, paddingHorizontal: 18, paddingVertical: 9, borderRadius: 20, borderWidth: 1, borderColor: C.border, alignItems: "center" },
  editBtnSecondaryText: { color: C.text, fontSize: 14, fontWeight: "600" },

  attachmentCard: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: C.bg, borderRadius: 12, padding: 10, marginTop: 12 },
  attachmentIcon: { width: 36, height: 36, borderRadius: 8, backgroundColor: C.accentSoft, alignItems: "center", justifyContent: "center" },
  attachmentName: { color: C.text, fontSize: 13.5, fontWeight: "500" },
  attachmentSub: { color: C.textSecondary, fontSize: 11.5, marginTop: 1 },

  postFooter: { flexDirection: "row", alignItems: "center", marginTop: 14, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.divider, gap: 18 },
  iconTarget: { width: 38, height: 38, justifyContent: "center", alignItems: "center" },
  footerBtn: { minHeight: 36, minWidth: 36, flexDirection: "row", alignItems: "center", gap: 5 },
  footerCount: { color: C.textSecondary, fontSize: 13 },
  seenBy: { color: C.textSecondary, fontSize: 12, marginLeft: "auto" },

  commentsBlock: { marginTop: 12, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.divider },
  commentRow: { flexDirection: "row", marginBottom: 10 },
  commentAuthor: { color: C.text, fontSize: 13, fontWeight: "600" },
  commentBody: { color: C.text, fontSize: 13, marginTop: 1, lineHeight: 18 },
  commentInputRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 4 },
  commentInput: { flex: 1, minWidth: 0, backgroundColor: C.bg, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 9, color: C.text, fontSize: 13.5 },
});
