/**
 * Signers: for storage whose URLs need a token that expires (Microsoft Planetary Computer's SAS tokens).
 */

/**
 * Signs URLs that need a token. Pass signers in {@link CreateModelOptions.signers}; write one for your storage, or
 * take the ones a catalog library provides (for example `DEFAULT_SIGNERS` of `stac-finder`, for the Planetary
 * Computer).
 *
 * @example
 * ```ts
 * const signer: UrlSigner = {
 *     id: "my-storage",
 *     matches: (url) => new URL(url).hostname.endsWith(".my-storage.example"),
 *     sign: async (url) => {
 *         const signed = new URL(url);                               // the URL may already have a query
 *         signed.searchParams.set("token", await currentToken());    // currentToken: the application's
 *         return signed.toString();
 *     },
 * };
 * const model = await GeoTiffTileSetModel.create({url, signers: [signer]});
 * ```
 *
 * @category Sources
 */
export interface UrlSigner {
    /**
     * A name for the signer. A source may ask for it by this name (`sign: "my-storage"`), which is how a manifest or
     * a list of sources written as JSON says that a URL needs signing. The name does not let the signer be sent
     * anywhere: a source that names it with a URL it does not sign ({@link UrlSigner.signs}, else
     * {@link UrlSigner.matches}) is rejected, so a list of sources from elsewhere cannot send the signer, and its
     * token, to another host.
     */
    id?: string;
    /**
     * Whether this signer takes a URL that names no signer: the first signer that says yes signs it. Also what
     * confirms a source that names this signer, unless {@link UrlSigner.signs} is given. Test the host, not a
     * substring: `new URL(url).hostname.endsWith(".my-storage.example")`.
     *
     * @param url The URL of a source.
     * @returns True when {@link UrlSigner.sign} should be used for it.
     */
    matches(url: string): boolean;
    /**
     * Whether this signer may sign a URL when a source names it (`sign: "my-storage"`). Give it when that is wider
     * than {@link UrlSigner.matches}: a signer that cannot tell from the URL alone whether it is its own (every Azure
     * storage account has the same kind of URL) takes none unprompted, and says here which hosts it signs for when
     * asked by name. Default: {@link UrlSigner.matches}.
     *
     * @param url The URL of a source that names this signer.
     * @returns True when the signer signs URLs like this one.
     */
    signs?(url: string): boolean;
    /**
     * Signs a URL, for example by appending a token. Called once when the source is opened, and again when a read
     * fails: the file is then reopened with the new URL and the read is retried once. It may be called for many
     * sources at the same time (a model opens eight files at once), and again for a URL it has signed before: it
     * must give a URL that works each time. Keep the token yourself and renew it once for all callers; do not start a
     * renewal per call.
     *
     * @param url The URL as given.
     * @returns A promise of the URL to request.
     */
    sign(url: string): Promise<string>;
}
