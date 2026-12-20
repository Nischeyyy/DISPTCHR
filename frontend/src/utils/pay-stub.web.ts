// Fetch the protected document in place so the temporary URL stays out of
// browser history and a popup blocker cannot swallow the download.
export async function openPayStub(url: string) {
  const response = await fetch(url, {
    cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
  });
  if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "application/pdf") {
    throw new Error("Unable to retrieve the pay stub.");
  }
  const file = await response.blob();
  if (await file.slice(0, 5).text() !== "%PDF-") throw new Error("Invalid document.");
  const href = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = href;
  link.download = "pay-stub.pdf";
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 30000);
  }
}
