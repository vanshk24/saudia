import { TicketListResult, TicketListEntry, normalizeTicketNumber } from './readTicketList';
import { parseLastName } from './saudiaBot';

export interface MatchResult {
  lastName: string;
  source: 'ticket-exact' | 'ticket-fuzzy' | 'modal' | 'fallback';
  confidence: number;
  isFuzzy: boolean;
  fuzzyNote?: string;
  origNo?: string;
  travelClass?: string;
}

/**
 * Calculates the Levenshtein edit distance between two strings.
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const row: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = i;
    for (let j = 1; j <= b.length; j++) {
      const val = a[i - 1] === b[j - 1] ? row[j - 1] : Math.min(row[j - 1], prev, row[j]) + 1;
      row[j - 1] = prev;
      prev = val;
    }
    row[b.length] = prev;
  }
  return row[b.length];
}

/**
 * Checks whether any significant word of a reference surname appears inside the extracted full name.
 * e.g. surname="SAN PEDRO", fullName="Mr. Jollie San Pedro" -> true
 *      surname="SABINO", fullName="Ms. Melanie Sabino" -> true
 *      surname="MOHAMMADSAID", fullName="Mr. Mohammad Said" -> true
 */
export function surnameMatchesFullName(surname: string, fullName: string): boolean {
  if (!surname || !fullName) return false;

  const cleanSur = surname.toLowerCase().replace(/[^a-z0-9]/g, '');
  const cleanFull = fullName.toLowerCase().replace(/[^a-z0-9]/g, '');

  if (cleanFull.includes(cleanSur)) return true;

  // Word-by-word check for compound surnames (e.g. "SAN PEDRO" -> "san", "pedro")
  const surWords = surname.toLowerCase().split(/[\s\-']+/).filter(w => w.length >= 3);
  if (surWords.length > 0 && surWords.some(w => cleanFull.includes(w))) {
    return true;
  }

  // Check reverse: if full name words contain surname
  const fullWords = fullName.toLowerCase().split(/[\s\-']+/).filter(w => w.length >= 3);
  if (fullWords.length > 0 && fullWords.some(w => cleanSur.includes(w))) {
    return true;
  }

  return false;
}

/**
 * Resolves the passenger's exact surname using a 4-tier decision engine:
 * 1. Exact match in reference ticket list (100% confidence)
 * 2. Fuzzy match in reference ticket list (1-2 digit discrepancy) + Full Name cross-check (highlighted)
 * 3. Modal extracted surname (read from active form input)
 * 4. Algorithmic fallback from full name
 */
export function resolvePassengerLastName(
  extractedTicket: string | undefined,
  extractedFullName: string | undefined,
  modalLastName: string | undefined,
  ticketList?: TicketListResult | null
): MatchResult {
  // Split comma/semicolon/slash-separated multi-ticket strings (e.g. "065-2205148342,065-2204509893")
  const candidateTickets = (extractedTicket || '')
    .split(/[,;/]+/)
    .map(t => normalizeTicketNumber(t))
    .filter(t => t.length >= 6);
  const fullName = (extractedFullName || '').trim();

  // Tier 1: Exact Ticket List Match (check every candidate ticket if passenger has multiple)
  if (ticketList && candidateTickets.length > 0) {
    for (const normTicket of candidateTickets) {
      if (ticketList.byTicketNo.has(normTicket)) {
        const entry = ticketList.byTicketNo.get(normTicket)!;
        return {
          lastName: entry.lastName,
          source: 'ticket-exact',
          confidence: 1.0,
          isFuzzy: false,
          origNo: entry.origNo,
          travelClass: entry.travelClass,
        };
      }
    }
  }

  // Tier 2: Fuzzy Ticket List Match (1 or 2 digit discrepancy) with mandatory Name cross-check
  if (ticketList && candidateTickets.length > 0 && ticketList.entries.length > 0) {
    let bestEntry: TicketListEntry | null = null;
    let bestCandidateTicket = '';
    let minDistance = 999;

    for (const normTicket of candidateTickets) {
      if (normTicket.length < 8) continue;
      for (const entry of ticketList.entries) {
        // Must be roughly the same length (within 1 char)
        if (Math.abs(entry.ticketNo.length - normTicket.length) > 1) continue;

        const dist = levenshteinDistance(normTicket, entry.ticketNo);
        if (dist <= 2 && dist < minDistance) {
          // MANDATORY SAFETY CROSS-CHECK: Candidate surname must appear in on-screen Full Name
          if (surnameMatchesFullName(entry.lastName, fullName)) {
            minDistance = dist;
            bestEntry = entry;
            bestCandidateTicket = normTicket;
          }
        }
      }
    }

    if (bestEntry && minDistance <= 2) {
      return {
        lastName: bestEntry.lastName,
        source: 'ticket-fuzzy',
        confidence: 0.85,
        isFuzzy: true,
        fuzzyNote: `Fuzzy matched ticket ${bestEntry.ticketNo} (${minDistance} digit mismatch from ${bestCandidateTicket}). Verified with Full Name "${fullName}".`,
        origNo: bestEntry.origNo,
        travelClass: bestEntry.travelClass,
      };
    }
  }

  // Tier 3: Modal extracted last name (from Saudia Personal Details edit dialog)
  if (modalLastName && modalLastName.trim().length > 0) {
    return {
      lastName: modalLastName.trim(),
      source: 'modal',
      confidence: 0.9,
      isFuzzy: false,
    };
  }

  // Tier 4: Algorithmic fallback
  return {
    lastName: parseLastName(fullName),
    source: 'fallback',
    confidence: 0.5,
    isFuzzy: false,
  };
}
