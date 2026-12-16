import { useState } from 'react';

export default function PrivateImage({ src, label }) {
  const [failed, setFailed] = useState(false);
  return (
    <figure className="min-w-0 border border-gray-200 rounded-lg p-2">
      {failed ? (
        <div className="text-sm p-3" role="alert">
          Preview unavailable. Check access or open the original in a compatible viewer.
          <button type="button" className="ml-2 underline" onClick={() => setFailed(false)}>Retry</button>
        </div>
      ) : (
        <img src={src} alt={label} onError={() => setFailed(true)}
          className="w-full h-44 object-contain bg-gray-50 rounded" />
      )}
      <figcaption className="mt-2 text-sm">
        <a className="underline text-blue-700" href={src} target="_blank" rel="noopener noreferrer">
          Open {label}
        </a>
      </figcaption>
    </figure>
  );
}
