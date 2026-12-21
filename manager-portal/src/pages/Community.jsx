import LoadingState from "../components/ui/loading-state";
import { useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Trash2, Users } from 'lucide-react';
import { api } from '../api/client.js';
import Modal from '../components/Modal.jsx';
import PrivateImage from '../components/PrivateImage.jsx';
import LoadFailure from '../components/LoadFailure.jsx';

const categories = { announcement: 'Announcement', event: 'Event', recognition: 'Recognition' };
const endpoint = '/community/posts';

export default function Community() {
  const [posts, setPosts] = useState([]);
  const [next, setNext] = useState(null);
  const [reading, setReading] = useState(true);
  const [failure, setFailure] = useState('');
  const [dialog, setDialog] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const submitting = useRef(false);

  async function load(before) {
    const current = ++sequence.current;
    setReading(true);
    setFailure('');
    try {
      const query = new URLSearchParams({ limit: '25' });
      if (before) query.set('before', before);
      const data = await api.get(endpoint + '?' + query);
      if (current !== sequence.current) return;
      setPosts(previous => before ? [...previous, ...data.posts] : data.posts);
      setNext(data.next_cursor);
    } catch (cause) {
      if (current === sequence.current) setFailure(cause.message);
    } finally {
      if (current === sequence.current) setReading(false);
    }
  }
  useEffect(() => {
    load();
    return () => { sequence.current += 1; };
  }, []);

  function show(value) {
    if (submitting.current) return;
    setError('');
    setDialog(value);
  }
  async function submit(event) {
    event.preventDefault();
    if (submitting.current) return;
    const fields = new FormData(event.currentTarget);
    const body = String(fields.get('body') || '').trim();
    if (!dialog.id && !body) return setError('Write an update before posting.');
    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      if (dialog.id) await api.del('/admin/community/posts/' + encodeURIComponent(dialog.id));
      else await api.post(endpoint, { body, type: fields.get('type') });
      setDialog(null);
      load();
    } catch (cause) {
      setError(cause.message);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return <section className="mx-auto max-w-3xl space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Community</h1>
        <p className="mt-1 text-sm text-gray-600">Review posts and replies visible to all staff.</p>
      </div>
      <div className="flex items-center gap-2">
        <button className="btn-secondary" aria-label="Refresh posts" disabled={reading} onClick={() => load()}>
          <RefreshCw size={16} aria-hidden />
        </button>
        <button className="btn-primary inline-flex items-center gap-2" onClick={() => show({})}>
          <Plus size={16} aria-hidden />New post
        </button>
      </div>
    </header>
    {failure ? <LoadFailure message={failure} onRetry={() => load()} /> : <>
      {!reading && !posts.length && <div className="card py-12 text-center">
        <Users aria-hidden className="mx-auto mb-3" />
        <h2 className="font-semibold">No community posts yet</h2>
        <p className="mt-1 text-sm text-gray-600">Share an event or recognize someone on the team.</p>
      </div>}
      {posts.map(post => <article key={post.id} className="card space-y-3 [overflow-wrap:anywhere]">
        <header className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">{post.author_name}</h2>
            <p className="text-xs text-gray-600">{categories[post.type] || 'Staff post'} · {new Date(post.created_at).toLocaleString()}</p>
          </div>
          <button className="btn-secondary inline-flex items-center gap-2" disabled={reading} onClick={() => show(post)}>
            <Trash2 size={15} aria-hidden />Remove
          </button>
        </header>
        {post.title && <p className="font-semibold">{post.title}</p>}
        <p className="whitespace-pre-wrap text-sm">{post.body}</p>
        {post.attachments.map((file, index) => {
          if (!/^\/api\/files\/attachments\/[\w.-]+$/.test(file.url)) return null;
          return file.kind === 'image'
            ? <PrivateImage key={index} src={file.url} label={file.name} />
            : <a key={index} href={file.url} className="block underline" target="_blank" rel="noopener noreferrer">{file.name}</a>;
        })}
        {post.comments.length > 0 && <details className="border-t border-gray-100 pt-3 text-sm">
          <summary className="cursor-pointer font-medium">Replies ({post.comments.length})</summary>
          {post.comments.map(reply => <div key={reply.id} className="mt-3 rounded-xl bg-gray-50 p-3">
            <strong>{reply.user_name}</strong><p className="whitespace-pre-wrap">{reply.body}</p>
          </div>)}
        </details>}
      </article>)}
      {reading ? <LoadingState title="Loading posts" detail="Fetching the latest messages." compact /> : next &&
        <button className="btn-secondary" onClick={() => load(next)}>Load older posts</button>}
    </>}
    {dialog && <Modal title={dialog.id ? 'Remove post?' : 'New community post'} onClose={() => show(null)}>
      <form onSubmit={submit} className="space-y-4">
        {dialog.id ? <>
          <p>This permanently removes the post by {dialog.author_name} and all its replies for everyone.</p>
          <blockquote className="rounded-xl bg-gray-50 p-3 text-sm [overflow-wrap:anywhere]">{dialog.body}</blockquote>
        </> : <>
          <p className="text-sm text-gray-600">Visible to all staff in Community. For a site message or read receipts, use Announcements.</p>
          <label className="block text-sm font-medium">Post type
            <select className="mt-1 block w-full rounded-xl border p-3" name="type" disabled={saving}>
              {Object.entries(categories).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </select>
          </label>
          <label className="block text-sm font-medium">Message
            <textarea name="body" className="mt-1 block w-full rounded-xl border p-3" rows={5} maxLength={4000} required readOnly={saving} />
          </label>
        </>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <footer className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary" disabled={saving} onClick={() => show(null)}>Cancel</button>
          <button type="submit" className={dialog.id ? 'rounded-xl bg-red-700 px-4 py-2 font-semibold text-white' : 'btn-primary'} disabled={saving}>
            {saving ? 'Saving…' : dialog.id ? 'Remove post' : 'Post to all staff'}
          </button>
        </footer>
      </form>
    </Modal>}
  </section>;
}
