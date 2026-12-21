import { LoaderCircle } from "lucide-react";

export default function LoadingState({title, detail, compact=false, announced=false}:{
  title:string; detail:string; compact?:boolean; announced?:boolean;
}) {
  return <div role={announced ? undefined : "status"} aria-hidden={announced || undefined}
    className={`flex w-full items-center justify-center px-4 py-5 text-center ${compact ? "min-h-36" : "min-h-[300px]"}`}>
    <div className="flex max-w-sm flex-col items-center gap-2">
      <span className="mb-1 grid size-10 place-items-center rounded-xl bg-gray-100 text-gray-700">
        <LoaderCircle size={18} aria-hidden className="motion-safe:animate-spin"/>
      </span>
      <strong className="text-base font-semibold tracking-tight text-gray-900">{title}</strong>
      <span className="text-sm leading-5 text-gray-600">{detail}</span>
    </div>
  </div>;
}
