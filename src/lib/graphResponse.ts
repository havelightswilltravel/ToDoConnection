// A service error can follow an accepted create or send. Replaying a POST
// is safe here only for the read-only batch built by fetchAllTasks.
export function retryGraph(path: string, method: string, status: number) {
  const read = method.toUpperCase() === 'GET' || path === '/$batch'
  return status === 429 || (read && (status === 503 || status === 504))
}

export async function graphResult<T>(path: string, response: Response): Promise<T> {
  // sendMail acknowledges delivery to the queue with 202 and no JSON body.
  if (response.status === 204 || (path === '/me/sendMail' && response.status === 202)) {
    return undefined as T
  }
  return response.json() as Promise<T>
}
