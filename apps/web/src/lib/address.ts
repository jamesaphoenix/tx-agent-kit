/** An address without its query, which can hold a secret such as the token of a reset link. */
export const withoutQuery = (address: string): string => address.replace(/[?#].*$/su, "");
