import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { randomUUID } from 'expo-crypto';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetVisualStorySceneComments, getGetVisualStorySceneCommentsQueryKey,
  useAddVisualStorySceneComment, useEditVisualStoryComment, useDeleteVisualStoryComment,
  useSetVisualStoryCommentReaction,
} from '@workspace/api-client-react';
import type { VisualStoryCommentReactionInputReaction } from '@workspace/api-client-react';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { useCommunity } from '@/context/CommunityContext';
import { useColors } from '@/hooks/useColors';

const REACTIONS: Exclude<VisualStoryCommentReactionInputReaction, null>[] = ['❤️', '😍', '😂', '😮', '😢', '👏', '📖', '👍'];

export function VisualStoryComments({ sceneId }: { sceneId: string }) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { userId } = useCommunity();
  const [parentId, setParentId] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const queryParams = parentId ? { parentId } : undefined;
  const queryKey = getGetVisualStorySceneCommentsQueryKey(sceneId, queryParams);
  const comments = useGetVisualStorySceneComments(sceneId, queryParams, {
    query: { queryKey, refetchOnMount: 'always', staleTime: 10_000 },
  });
  const add = useAddVisualStorySceneComment();
  const edit = useEditVisualStoryComment();
  const remove = useDeleteVisualStoryComment();
  const reaction = useSetVisualStoryCommentReaction();

  const submit = async () => {
    const trimmed = body.trim();
    if (!trimmed) return;
    try {
      if (editingId) {
        await edit.mutateAsync({ id: editingId, data: { body: trimmed } });
      } else {
        await add.mutateAsync({ id: sceneId, data: { clientId: randomUUID(), body: trimmed, parentId: replyTo } });
      }
      setBody('');
      setEditingId(null);
      setReplyTo(null);
      setNotice(null);
      await queryClient.invalidateQueries({ queryKey: getGetVisualStorySceneCommentsQueryKey(sceneId) });
      if (parentId) await queryClient.invalidateQueries({ queryKey });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Yorum gönderilemedi.');
    }
  };

  return (
    <KeyboardAvoidingView testID="visual-story-comments" style={[styles.screen, { backgroundColor: colors.background }]} behavior="padding" keyboardVerticalOffset={0}>
      <View style={[styles.top, { borderColor: colors.border }]}>
        {parentId ? (
          <Pressable testID="visual-story-comments-back" accessibilityRole="button" accessibilityLabel="Yorumlara dön"
            onPress={() => setParentId(null)} style={styles.iconButton}><Feather name="arrow-left" size={20} color={colors.foreground} /></Pressable>
        ) : null}
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.foreground }]}>{parentId ? 'Yanıtlar' : 'Sahne yorumları'}</Text>
        <Pressable testID="visual-story-comments-close" accessibilityRole="button" accessibilityLabel="Yorumları kapat"
          onPress={() => router.back()} style={styles.iconButton}><Feather name="x" size={20} color={colors.foreground} /></Pressable>
      </View>

      {comments.isLoading ? <ActivityIndicator color={colors.gold} style={{ margin: 24 }} />
        : comments.error ? (
          <View style={styles.empty}><Text style={{ color: colors.mutedForeground }}>Yorumlar yüklenemedi.</Text>
            <Pressable onPress={() => void comments.refetch()}><Text style={{ color: colors.primary }}>Yeniden dene</Text></Pressable></View>
        ) : (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
            {!comments.data?.items.length ? <Text style={{ color: colors.mutedForeground, textAlign: 'center', paddingVertical: 26 }}>İlk yorumu sen yaz.</Text> : null}
            {comments.data?.items.map((item) => (
              <View key={item.id} testID={`visual-story-comment-${item.id}`} style={[styles.comment, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <View style={styles.commentHead}>
                  <Text style={{ color: colors.foreground, fontWeight: '700', flex: 1 }}>{item.author.nickname}</Text>
                  {item.author.id === userId && !item.deleted ? (
                    <View style={{ flexDirection: 'row', gap: 12 }}>
                      <Pressable testID={`visual-story-comment-edit-${item.id}`} accessibilityRole="button" accessibilityLabel="Yorumu düzenle"
                        onPress={() => { setEditingId(item.id); setBody(item.body); setReplyTo(null); }}>
                        <Feather name="edit-2" size={15} color={colors.mutedForeground} />
                      </Pressable>
                      <Pressable testID={`visual-story-comment-delete-${item.id}`} accessibilityRole="button" accessibilityLabel="Yorumu sil"
                        onPress={async () => {
                          try { await remove.mutateAsync({ id: item.id }); await queryClient.invalidateQueries({ queryKey }); }
                          catch (error) { setNotice(error instanceof Error ? error.message : 'Yorum silinemedi.'); }
                        }}>
                        <Feather name="trash-2" size={15} color={colors.destructive} />
                      </Pressable>
                    </View>
                  ) : null}
                </View>
                <Text style={{ color: colors.foreground, lineHeight: 21, marginTop: 6 }}>{item.body}</Text>
                <View style={styles.actions}>
                  <Pressable testID={`visual-story-comment-reply-${item.id}`} onPress={() => { setReplyTo(item.id); setEditingId(null); }}
                    style={styles.reply}>
                    <Feather name="corner-up-left" size={14} color={colors.gold} />
                    <Text style={{ color: colors.primary, fontSize: 12 }}>Yanıtla</Text>
                  </Pressable>
                  {item.replyCount > 0 ? (
                    <Pressable testID={`visual-story-comment-replies-${item.id}`} onPress={() => setParentId(item.id)} style={styles.reply}>
                      <Text style={{ color: colors.primary, fontSize: 12 }}>{item.replyCount} yanıtı gör</Text>
                    </Pressable>
                  ) : null}
                </View>
                <View style={styles.reactions}>
                  {REACTIONS.map((symbol) => {
                    const existing = item.reactions.find((entry) => entry.reaction === symbol);
                    return (
                      <Pressable key={symbol} testID={`visual-story-reaction-${item.id}-${symbol}`} accessibilityRole="button"
                        accessibilityLabel={`${symbol} tepkisi, ${existing?.count ?? 0}`}
                        accessibilityState={{ selected: !!existing?.selected }}
                        onPress={async () => {
                          try {
                            await reaction.mutateAsync({ id: item.id, data: { reaction: existing?.selected ? null : symbol } });
                            await queryClient.invalidateQueries({ queryKey });
                          } catch (error) { setNotice(error instanceof Error ? error.message : 'Tepki kaydedilemedi.'); }
                        }}
                        style={[styles.reaction, { borderColor: existing?.selected ? colors.gold : colors.border }]}>
                        <Text style={{ fontSize: 12 }}>{symbol}{existing?.count ? ` ${existing.count}` : ''}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ))}
          </ScrollView>
        )}

      <View style={[styles.composer, { backgroundColor: colors.card, borderColor: colors.border }]}>
        {replyTo ? <Text style={{ color: colors.gold, fontSize: 12, marginBottom: 6 }}>Yanıt yazıyorsun</Text> : null}
        {editingId ? <Text style={{ color: colors.gold, fontSize: 12, marginBottom: 6 }}>Yorumunu düzenliyorsun</Text> : null}
        <View style={styles.inputRow}>
          <TextInput testID="visual-story-comment-input" value={body} onChangeText={setBody} multiline maxLength={1000}
            placeholder="Yorumunu yaz" placeholderTextColor={colors.mutedForeground}
            style={[styles.input, { color: colors.foreground, borderColor: colors.border }]} />
          <Pressable testID="visual-story-comment-send" accessibilityRole="button" accessibilityLabel={editingId ? 'Yorumu kaydet' : 'Yorum gönder'}
            disabled={!body.trim() || add.isPending || edit.isPending}
            onPress={() => void submit()} style={[styles.send, { backgroundColor: colors.primary, opacity: !body.trim() ? 0.45 : 1 }]}>
            <Feather name="send" size={16} color={colors.primaryForeground} />
          </Pressable>
        </View>
        {notice ? <Text accessibilityLiveRegion="polite" style={{ color: colors.destructive, fontSize: 12, marginTop: 6 }}>{notice}</Text> : null}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  top: { minHeight: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, paddingHorizontal: 16 },
  heading: { fontSize: 17, fontWeight: '700', flex: 1, textAlign: 'center' },
  iconButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 14, gap: 10, paddingBottom: 20 },
  comment: { borderWidth: 1, borderRadius: 16, padding: 12 },
  commentHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  actions: { flexDirection: 'row', gap: 15, marginTop: 10 },
  reply: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  reactions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 },
  reaction: { minHeight: 28, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 14 },
  composer: { padding: 12, borderTopWidth: 1 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, minHeight: 42, maxHeight: 120, borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  send: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  empty: { alignItems: 'center', justifyContent: 'center', gap: 10, flex: 1 },
});
