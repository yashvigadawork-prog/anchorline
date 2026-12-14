import Link from "next/link";
import { HarborArt } from "@/components/Art";

export default function NotFound() {
  return (
    <div className="card text-center">
      <HarborArt className="mx-auto mb-4 h-32" />
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="mt-2">This family page does not exist.</p>
      <p className="mt-4"><Link href="/" className="btn no-underline">Back to the start page</Link></p>
    </div>
  );
}
