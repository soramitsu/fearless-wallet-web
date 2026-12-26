import { knownMetadata, addMetadata } from '@polkadot/extension-chains';
import { type MetadataDef } from '@polkadot/extension-inject/types';
import { BehaviorSubject } from 'rxjs';
import MetadataStore from '@extension-base/stores/Metadata';
import { getId } from '@extension-base/utils';
import { type RequestService } from '@extension-base/services';
import { extractMetadata } from '@extension-base/services/request-service/helper';
import { publishRemoval } from '@extension-base/services/request-service/queueUpdates';
import type { MetaRequest, Resolver, MetadataRequest } from '@extension-base/background/types/types';
import type { HexString } from '@polkadot/util/types';

export class MetadataRequestHandler {
  private readonly requestService: RequestService;
  private readonly metaStore: MetadataStore = new MetadataStore();
  readonly metaRequests: Record<string, MetaRequest> = {};
  public readonly metaSubject = new BehaviorSubject<MetadataRequest[]>([]);

  constructor(requestService: RequestService) {
    this.requestService = requestService;

    extractMetadata(this.metaStore);
  }

  public get knownMetadata(): MetadataDef[] {
    return knownMetadata();
  }

  public get allMetaRequests(): MetadataRequest[] {
    return Object.values(this.metaRequests).map(({ id, request, url }): MetadataRequest => ({ id, request, url }));
  }

  public get numMetaRequests(): number {
    return Object.keys(this.metaRequests).length;
  }

  public getMetaRequest(id: string): MetaRequest {
    return this.metaRequests[id];
  }

  public async saveMetadata(meta: MetadataDef): Promise<void> {
    const genesisHash = meta.genesisHash.toLowerCase() as HexString;
    const definition = { ...meta, genesisHash };
    // One entry per chain. One kept under another letter case is removed from storage; the chains registry cannot
    // drop it, so until the next start it holds the approved definition too.
    const aliases = knownMetadata()
      .map(({ genesisHash: key }) => key)
      .filter((key) => key !== genesisHash && key.toLowerCase() === genesisHash);

    // One queued store operation that writes the definition first and removes the other spellings only after it
    // landed. Removing them first lost the chain's metadata whenever the write then failed, with the request still
    // pending. A failure here reaches the popup and changes nothing.
    await this.metaStore.replaceAndWait({ [genesisHash]: definition }, aliases);

    aliases.forEach((key) => addMetadata({ ...definition, genesisHash: key }));
    addMetadata(definition);
  }

  private updateIconMeta(shouldClose?: boolean): void {
    this.metaSubject.next(this.allMetaRequests);
    this.requestService.updateIcon(shouldClose);
  }

  private metaComplete = (
    id: string,
    resolve: (result: boolean) => void,
    reject: (error: Error) => void
  ): Resolver<boolean> => {
    const complete = (): void => {
      delete this.metaRequests[id];
      publishRemoval(() => this.updateIconMeta(true));
    };

    return {
      reject: (error: Error): void => {
        complete();
        reject(error);
      },
      resolve: (result: boolean): void => {
        complete();
        resolve(result);
      },
    };
  };

  public injectMetadata(url: string, request: MetadataDef): Promise<boolean> {
    return new Promise((resolve, reject): void => {
      // Signing matches a genesis hash in any letter case, so metadata is kept under the lower-case one.
      if (typeof request?.genesisHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(request.genesisHash))
        throw new Error('Invalid metadata genesis hash');

      const id = getId();

      this.metaRequests[id] = {
        ...this.metaComplete(id, resolve, reject),
        id,
        request: { ...request, genesisHash: request.genesisHash.toLowerCase() as HexString },
        url,
      };

      try {
        this.updateIconMeta();
        this.requestService.popupOpen();
      } catch (error) {
        // The site gets this error, so nothing it could still approve may stay queued.
        this.metaRequests[id].reject(error as Error);
      }
    });
  }

  public resetWallet() {
    for (const request of Object.values(this.metaRequests)) request.reject(new Error('Reset wallet'));

    publishRemoval(() => this.metaSubject.next([]));
  }
}
