import { type NftService } from '@extension-base/services/nft-service';
import type { AlchemyNetwork } from '@extension-base/services/nft-service/consts';
import type {
  AlchemyContractsForOwnerResponse,
  AlchemyNft,
  AlchemyNftsForContractResponse,
  AlchemyOwnedNftsResponse,
  AvailableNftResponse,
  FearlessNft,
  NftState,
} from '@extension-base/services/nft-service/types';
import type State from '@extension-base/background/handlers/State';
import { isSameString } from '@/helpers';
import { withRequestTimeout } from '@/util/endpointFailover';

const DEFAULT_ALCHEMY_API_KEY = 'demo';
const ALCHEMY_NFT_API_VERSION = 'v3';
const ALCHEMY_REQUEST_TIMEOUT_MS = 20_000;
const IPFS_GATEWAY_URL = 'https://ipfs.io';

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;
type QueryParamValue = string | number | boolean | undefined | null | readonly string[];

const normalizeIpfsPath = (value: string, namespace: 'ipfs' | 'ipns') => {
  const path = value.slice(`${namespace}://`.length).replace(new RegExp(`^${namespace}/`), '');

  return path ? `${IPFS_GATEWAY_URL}/${namespace}/${path}` : undefined;
};

const sanitizeMediaUrl = (value?: string) => {
  const trimmed = value?.trim();

  if (!trimmed) return undefined;

  if (trimmed.startsWith('ipfs://')) return normalizeIpfsPath(trimmed, 'ipfs');
  if (trimmed.startsWith('ipns://')) return normalizeIpfsPath(trimmed, 'ipns');

  try {
    const url = new URL(trimmed);

    return url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
};

const firstSafeMediaUrl = (...values: (string | undefined)[]) => values.map(sanitizeMediaUrl).find(Boolean);

async function loadPages<Page extends { pageKey?: string }, Item>(
  read: (pageKey?: string) => Promise<Page>,
  items: (page: Page) => Item[]
): Promise<Item[]> {
  const result: Item[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    result.push(...items(page));
    cursor = page.pageKey;
    if (cursor && seen.has(cursor)) throw new Error('Repeated NFT pagination cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return result;
}

export default class AlchemyNftController {
  timespan: Record<string, number>;
  private readonly apiKey: string;
  private readonly fetchFn: FetchLike;

  constructor(
    private network: AlchemyNetwork,
    public chainId: string,
    private nftService: NftService,
    private state: State,
    fetchFn: FetchLike = globalThis.fetch.bind(globalThis)
  ) {
    this.apiKey = process.env.FL_WEB_ALCHEMY_API_ETHEREUM_KEY || DEFAULT_ALCHEMY_API_KEY;
    this.fetchFn = fetchFn;
    this.timespan = {};
  }

  get readableNetwork() {
    return (
      Object.values(this.state.networkService.networkMap).find(
        (net) => net.chainId.toLowerCase() === this.chainId.toString()
      )?.name ?? this.network
    );
  }

  getNfts(address: string, pageKey?: string, excludeFilters = this.nftService.excludeFilters(address)) {
    return this.request<AlchemyOwnedNftsResponse>('getNFTsForOwner', {
      owner: address,
      pageKey,
      excludeFilters,
      withMetadata: true,
    });
  }

  getCollectionsForOwner(address: string, pageKey?: string, excludeFilters = this.nftService.excludeFilters(address)) {
    return this.request<AlchemyContractsForOwnerResponse>('getContractsForOwner', {
      owner: address,
      pageKey,
      excludeFilters,
    });
  }

  convertNft(nft: AlchemyNft): FearlessNft {
    return {
      id: nft.tokenId,
      isOwned: false,
      meta: {
        description: nft.description,
        name: nft.name,
      },
      type: nft.tokenType ?? '',
      image: firstSafeMediaUrl(nft.image?.cachedUrl, nft.image?.pngUrl, nft.image?.originalUrl),
      creator: nft.mint?.mintAddress,
      network: this.readableNetwork,
      ownedBy: '',
      contentType: nft.image?.contentType,
    };
  }

  async getCollectionPage(contract: string, address: string, pageKey?: string): Promise<AvailableNftResponse> {
    const page = await this.request<AlchemyNftsForContractResponse>('getNFTsForContract', {
      contractAddress: contract,
      pageKey,
      withMetadata: true,
    });
    const collections = Object.values(this.nftService.nftMap[address.toLowerCase()]?.[this.chainId] ?? {});
    const owned = new Set(collections
      .filter((collection) => isSameString(collection.address, contract))
      .flatMap((collection) => collection.ownedNfts.map(({ id }) => id)));

    return {
      nfts: page.nfts.filter(({ tokenId }) => !owned.has(tokenId)).map((nft) => this.convertNft(nft)),
      pageKey: page.pageKey,
    };
  }

  async fetchNftsForWallet(ownerAddress: string): Promise<NftState> {
    // Each pagination cursor belongs to the query that produced it.
    const filters = [...this.nftService.excludeFilters(ownerAddress)];
    const [ownedNfts, collections] = await Promise.all([
      loadPages((key) => this.getNfts(ownerAddress, key, filters), (page) => page.ownedNfts),
      loadPages((key) => this.getCollectionsForOwner(ownerAddress, key, filters), (page) => page.contracts),
    ]);

    const network = Object.values(this.state.networkService.networkMap).find(({ chainId }) =>
      isSameString(chainId, this.chainId)
    );

    const ownedCollections: NftState = {};

    // Preserve a positive spam flag even if deduplication drops the record that supplied it.
    const spamContracts = new Set<string>();
    for (const item of collections) if (item.isSpam) spamContracts.add(item.address.toLowerCase());
    for (const { contract } of ownedNfts) if (contract.isSpam) spamContracts.add(contract.address.toLowerCase());

    const metadata = new Map(collections.map((item) => [item.address.toLowerCase(), item]));
    const addresses = new Map<string, string>();
    const seen = new Set<string>();

    for (const nft of ownedNfts) {
      const key = nft.contract.address.toLowerCase();
      const token = `${key}:${nft.tokenId}`;
      if (seen.has(token)) continue;
      seen.add(token);
      const contractAddress = addresses.get(key) ?? nft.contract.address;
      addresses.set(key, contractAddress);
      const collection = metadata.get(key);

      if (!ownedCollections[contractAddress]) {
        ownedCollections[contractAddress] = {
          name:
            collection?.openSeaMetadata?.collectionName ??
            collection?.name ??
            collection?.displayNft?.name ??
            nft.contract.openSeaMetadata?.collectionName ??
            nft.contract.name ??
            '',
          address: collection?.address ?? contractAddress,
          isSpam: spamContracts.has(key) || (collection?.isSpam ?? nft.contract.isSpam),
          image: firstSafeMediaUrl(
            collection?.image?.cachedUrl,
            collection?.openSeaMetadata?.imageUrl,
            collection?.image?.originalUrl,
            collection?.image?.pngUrl,
            nft.contract.openSeaMetadata?.imageUrl,
            nft.image?.cachedUrl
          ),
          network: network?.name ?? this.network,
          total: collection?.totalSupply ?? nft.contract.totalSupply,
          ownedNfts: [],
        };
      }

      const prepImg = firstSafeMediaUrl(
        nft.image?.cachedUrl,
        nft.image?.pngUrl,
        nft.image?.originalUrl,
        nft.contract.openSeaMetadata?.imageUrl
      );

      ownedCollections[contractAddress].ownedNfts.push({
        id: nft.tokenId,
        isOwned: true,
        meta: {
          description: nft.description,
          name: nft.name,
        }, //todo fill the req meta
        type: nft.tokenType ?? '',
        image: prepImg,
        creator: nft.mint?.mintAddress,
        network: network?.name ?? this.network,
        ownedBy: ownerAddress,
        contentType: nft.image?.contentType,
      });
    }

    return ownedCollections;
  }

  private async request<T>(endpoint: string, params: Record<string, QueryParamValue>): Promise<T> {
    const url = new URL(
      `https://${this.network}.g.alchemy.com/nft/${ALCHEMY_NFT_API_VERSION}/${this.apiKey}/${endpoint}`
    );

    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null) continue;

      if (Array.isArray(value)) {
        for (const item of value) url.searchParams.append(`${key}[]`, item);
      } else {
        url.searchParams.set(key, String(value));
      }
    }

    return withRequestTimeout(async (signal) => {
      const response = await this.fetchFn(url, {
        signal,
        headers: {
          'Alchemy-Ethers-Sdk-Method': endpoint,
        },
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');

        throw new Error(`Alchemy NFT ${endpoint} failed with ${response.status}: ${body.slice(0, 200)}`);
      }

      return response.json() as Promise<T>;
    }, ALCHEMY_REQUEST_TIMEOUT_MS, () => new Error(`Alchemy NFT ${endpoint} timed out`));
  }
}
