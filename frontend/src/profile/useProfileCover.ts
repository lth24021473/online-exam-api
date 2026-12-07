import { useProfileImage } from './useProfileImage'

export function useProfileCover(userId: string, initialUrl?: string | null) {
  const {
    image,
    saving,
    storageUnavailable,
    error,
    notice,
    updateImage,
    updateImageUrl,
    removeImage,
  } = useProfileImage(userId, 'cover', initialUrl)
  return {
    cover: image,
    saving,
    storageUnavailable,
    error,
    notice,
    updateCover: updateImage,
    updateCoverUrl: updateImageUrl,
    removeCover: removeImage,
  }
}
