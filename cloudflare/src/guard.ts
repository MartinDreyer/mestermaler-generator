// Decides whether a request may reach the panel. Cloudflare Access does the login and
// hands the verified identity to the Worker; this refuses everything else, so the panel
// stays closed if Access is missing, switched off or set up too broadly.

export interface AccessContext {
    getIdentity(): Promise<{ email?: string } | undefined>;
}

export interface Refusal {
    status: number;
    message: string;
}

export async function refuse(
    request: Request,
    access: AccessContext | undefined,
    adminEmail: string | undefined,
): Promise<Refusal | null> {
    const allowed = adminEmail?.trim().toLowerCase();
    if (!allowed) return { status: 503, message: "The panel is closed: ADMIN_EMAIL is not set." };
    if (!access) return { status: 403, message: "The panel is closed: log in through Cloudflare Access." };

    const identity = await access.getIdentity().catch(() => undefined);
    if (identity?.email?.trim().toLowerCase() !== allowed) return { status: 403, message: "This account may not use the panel." };

    // Another website must not be able to use the admin's login to change things.
    const origin = request.headers.get("origin");
    if (!["GET", "HEAD"].includes(request.method) && origin !== null && origin !== new URL(request.url).origin) {
        return { status: 403, message: "Cross-site requests are not allowed." };
    }
    return null;
}
